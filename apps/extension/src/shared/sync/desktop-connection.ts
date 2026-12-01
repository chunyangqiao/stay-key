import {
  SYNC_PROTOCOL_VERSION,
  normalizePairingCode,
  parsePairingError,
  parseSyncEnvelope,
  parseSyncError,
  parseSyncEvent,
  syncPairingResultSchema,
} from "@stay-key/protocol";

import { readJson } from "./response";
import { DEFAULT_DESKTOP_SERVICE_URL, envelopeUrl, eventsUrl, pairingUrl } from "./service-url";

import type { DesktopCredential } from "./desktop-credential";
import type { DesktopSyncCache } from "./desktop-sync-cache";
import type { PersistedVault } from "@stay-key/core";
import type { SyncConflict, SyncEnvelope } from "@stay-key/protocol";
import type { PairDesktopResult } from "@stay-key/ui/client";

const MAX_RECONNECT_DELAY_MS = 30_000;

export type DesktopSocket = Pick<WebSocket, "close"> & {
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
};

export type DesktopConnectionStatus = "unpaired" | "connecting" | "connected" | "disconnected";

export type DesktopConnectionState = {
  status: DesktopConnectionStatus;
  syncRevision?: number;
  authRevision?: number;
  cachedAt?: number;
  conflict?: SyncConflict;
};

export type DesktopConnectionPorts = {
  readCredential(): Promise<DesktopCredential | undefined>;
  writeCredential(credential: DesktopCredential): Promise<void>;
  readCache?(): Promise<DesktopSyncCache | undefined>;
  writeCache?(cache: DesktopSyncCache): Promise<void>;
  removeCache?(): Promise<void>;
  onEnvelope?(envelope: SyncEnvelope, info: { authChanged: boolean }): Promise<void>;
  serviceUrl?: string;
  fetch?: typeof fetch;
  createSocket?: (url: string) => DesktopSocket;
  reconnectDelayMs?: (attempt: number) => number;
  now?: () => number;
};

export type SubmitResult =
  | { ok: true; envelope: SyncEnvelope }
  | { ok: false; reason: "conflict" | "unavailable" | "incompatible" };

export type DesktopConnection = {
  init(): Promise<void>;
  getState(): DesktopConnectionState;
  pair(code: string): Promise<PairDesktopResult>;
  submit(vault: PersistedVault, options?: { authChanged?: boolean }): Promise<SubmitResult>;
  ensureConnected(): Promise<void>;
  stop(): void;
  subscribe(listener: () => void): () => void;
};

export function createDesktopConnection(ports: DesktopConnectionPorts): DesktopConnection {
  const serviceUrl = ports.serviceUrl ?? DEFAULT_DESKTOP_SERVICE_URL;
  const request = ports.fetch ?? fetch;
  const createSocket = ports.createSocket ?? ((url: string) => new WebSocket(url));
  const reconnectDelay =
    ports.reconnectDelayMs ??
    ((attempt: number) => Math.min(MAX_RECONNECT_DELAY_MS, 1_000 * 2 ** Math.max(0, attempt - 1)));
  const now = ports.now ?? Date.now;

  const listeners = new Set<() => void>();
  let status: DesktopConnectionStatus = "unpaired";
  let credential: DesktopCredential | undefined;
  let socket: DesktopSocket | undefined;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let reconnectAttempts = 0;
  let stopped = false;
  let initializing: Promise<void> | undefined;
  let syncRevision: number | undefined;
  let authRevision: number | undefined;
  let cached: DesktopSyncCache | undefined;
  let applied: SyncEnvelope | undefined;
  let conflict: SyncConflict | undefined;
  let pendingSubmit: { syncRevision: number; authRevision: number } | undefined;
  let fetchQueue = Promise.resolve();

  function notify(): void {
    for (const listener of listeners) {
      listener();
    }
  }

  function setStatus(next: DesktopConnectionStatus): void {
    if (status === next) {
      return;
    }
    status = next;
    notify();
  }

  function state(): DesktopConnectionState {
    return {
      status,
      ...(syncRevision === undefined ? {} : { syncRevision }),
      ...(authRevision === undefined ? {} : { authRevision }),
      ...(cached === undefined ? {} : { cachedAt: cached.cachedAt }),
      ...(conflict === undefined ? {} : { conflict }),
    };
  }

  function scheduleReconnect(): void {
    if (stopped || credential === undefined || reconnectTimer !== undefined) {
      return;
    }
    reconnectAttempts += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      connect();
    }, reconnectDelay(reconnectAttempts));
  }

  function disconnectSocket(): void {
    const active = socket;
    socket = undefined;
    active?.close();
  }

  function connect(): void {
    if (stopped || credential === undefined || socket !== undefined) {
      return;
    }

    let next: DesktopSocket;
    try {
      next = createSocket(eventsUrl(serviceUrl, credential.token));
    } catch {
      scheduleReconnect();
      return;
    }

    socket = next;
    next.onopen = () => {
      if (socket !== next) {
        return;
      }
      reconnectAttempts = 0;
      setStatus("connected");
    };
    next.onmessage = (event) => {
      if (socket !== next || typeof event.data !== "string") {
        return;
      }
      let payload: unknown;
      try {
        payload = JSON.parse(event.data);
      } catch {
        return;
      }
      const parsed = parseSyncEvent(payload);
      if (parsed === undefined) {
        return;
      }
      const wasConnected = status === "connected";
      syncRevision = parsed.syncRevision;
      authRevision = parsed.authRevision;
      if (wasConnected) {
        notify();
      } else {
        setStatus("connected");
      }
      if (cached === undefined || parsed.syncRevision > cached.envelope.syncRevision) {
        if (pendingSubmit === undefined || parsed.syncRevision !== pendingSubmit.syncRevision) {
          void fetchEnvelope();
        }
      }
    };
    next.onclose = () => {
      if (socket !== next) {
        return;
      }
      socket = undefined;
      setStatus("disconnected");
      scheduleReconnect();
    };
    next.onerror = () => {
      if (socket !== next) {
        return;
      }
      socket = undefined;
      try {
        next.close();
      } catch {
        // The socket is already unusable.
      }
      setStatus("disconnected");
      scheduleReconnect();
    };
    setStatus("connecting");
  }

  function fetchEnvelope(): Promise<void> {
    const next = fetchQueue.then(async () => {
      if (stopped || credential === undefined) {
        return;
      }
      let response: Response;
      try {
        response = await request(envelopeUrl(serviceUrl), {
          headers: { authorization: `Bearer ${credential.token}` },
        });
      } catch {
        return;
      }
      if (response.status !== 200) {
        return;
      }
      const parsed = parseSyncEnvelope(await readJson(response));
      if (!parsed.ok || stopped) {
        return;
      }
      if (applied !== undefined && parsed.envelope.syncRevision < applied.syncRevision) {
        return;
      }
      const authChanged =
        applied !== undefined &&
        parsed.envelope.authRevision > applied.authRevision &&
        (pendingSubmit === undefined || parsed.envelope.authRevision > pendingSubmit.authRevision);
      const cache: DesktopSyncCache = { envelope: parsed.envelope, cachedAt: now() };
      cached = cache;
      applied = parsed.envelope;
      syncRevision = parsed.envelope.syncRevision;
      authRevision = parsed.envelope.authRevision;
      await ports.writeCache?.(cache);
      await ports.onEnvelope?.(parsed.envelope, { authChanged });
      notify();
    });
    fetchQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async function load(): Promise<void> {
    try {
      cached = await ports.readCache?.();
    } catch {
      cached = undefined;
    }
    if (cached !== undefined) {
      applied = cached.envelope;
      syncRevision = cached.envelope.syncRevision;
      authRevision = cached.envelope.authRevision;
    }
    try {
      credential = await ports.readCredential();
    } catch {
      credential = undefined;
    }
    if (credential === undefined) {
      setStatus("unpaired");
      return;
    }
    connect();
  }

  function init(): Promise<void> {
    initializing ??= load();
    return initializing;
  }

  async function pair(code: string): Promise<PairDesktopResult> {
    await init();

    let response: Response;
    try {
      response = await request(pairingUrl(serviceUrl), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: normalizePairingCode(code) }),
      });
    } catch {
      return { ok: false, error: "service-unavailable" };
    }

    if (response.status === 201) {
      const granted = syncPairingResultSchema.safeParse(await readJson(response));
      if (!granted.success) {
        return { ok: false, error: "service-unavailable" };
      }
      try {
        await ports.writeCredential(granted.data);
      } catch {
        return { ok: false, error: "service-unavailable" };
      }
      credential = granted.data;
      syncRevision = undefined;
      authRevision = undefined;
      cached = undefined;
      applied = undefined;
      conflict = undefined;
      await ports.removeCache?.();
      reconnectAttempts = 0;
      disconnectSocket();
      connect();
      return { ok: true };
    }

    return { ok: false, error: pairingError(await readJson(response)) };
  }

  return {
    init,
    getState: state,
    pair,
    async submit(vault, options = {}) {
      await init();
      if (stopped || credential === undefined) {
        return { ok: false, reason: "unavailable" };
      }
      const body: SyncEnvelope = {
        protocolVersion: SYNC_PROTOCOL_VERSION,
        syncRevision: applied?.syncRevision ?? 0,
        authRevision: (applied?.authRevision ?? 0) + (options.authChanged ? 1 : 0),
        vault,
      };
      pendingSubmit = { syncRevision: body.syncRevision + 1, authRevision: body.authRevision };
      try {
        let response: Response;
        try {
          response = await request(envelopeUrl(serviceUrl), {
            method: "PUT",
            headers: {
              authorization: `Bearer ${credential.token}`,
              "content-type": "application/json",
            },
            body: JSON.stringify(body),
          });
        } catch {
          return { ok: false, reason: "unavailable" };
        }
        if (response.status === 409) {
          const error = parseSyncError(await readJson(response));
          if (error?.code !== "sync-conflict") {
            return { ok: false, reason: "unavailable" };
          }
          conflict = {
            expectedSyncRevision: error.expectedSyncRevision,
            currentSyncRevision: error.currentSyncRevision,
          };
          notify();
          await fetchEnvelope();
          return { ok: false, reason: "conflict" };
        }
        if (response.status === 426) {
          return { ok: false, reason: "incompatible" };
        }
        if (response.status !== 200) {
          return { ok: false, reason: "unavailable" };
        }
        const parsed = parseSyncEnvelope(await readJson(response));
        if (!parsed.ok) {
          return { ok: false, reason: "unavailable" };
        }
        applied = parsed.envelope;
        cached = { envelope: parsed.envelope, cachedAt: now() };
        syncRevision = parsed.envelope.syncRevision;
        authRevision = parsed.envelope.authRevision;
        conflict = undefined;
        await ports.writeCache?.(cached);
        notify();
        return { ok: true, envelope: parsed.envelope };
      } finally {
        pendingSubmit = undefined;
      }
    },
    async ensureConnected() {
      await init();
      if (stopped || credential === undefined) {
        return;
      }
      if (reconnectTimer !== undefined) {
        clearTimeout(reconnectTimer);
        reconnectTimer = undefined;
      }
      if (socket !== undefined && status === "connected") {
        await fetchEnvelope();
        if (
          conflict !== undefined &&
          (applied?.syncRevision ?? 0) >= conflict.currentSyncRevision
        ) {
          conflict = undefined;
          notify();
        }
        return;
      }
      connect();
    },
    stop() {
      stopped = true;
      if (reconnectTimer !== undefined) {
        clearTimeout(reconnectTimer);
        reconnectTimer = undefined;
      }
      disconnectSocket();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

function pairingError(value: unknown): Extract<PairDesktopResult, { ok: false }>["error"] {
  switch (parsePairingError(value)?.code) {
    case "pairing-code-invalid":
      return "invalid-code";
    case "pairing-code-expired":
      return "expired-code";
    case "pairing-code-used":
      return "used-code";
    case "pairing-request-invalid":
      return "invalid-request";
    case "pairing-unavailable":
      return "unavailable";
    default:
      return "service-unavailable";
  }
}
