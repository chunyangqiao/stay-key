import {
  SYNC_PROTOCOL_VERSION,
  SYNC_PROTOCOL_VERSION_HEADER,
  SYNC_VAULT_RESET_HEADER,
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
  revocation?: "pending" | "cleared";
  syncRevision?: number;
  authRevision?: number;
  cachedAt?: number;
  conflict?: SyncConflict;
  incompatible?: boolean;
};

export type DesktopConnectionPorts = {
  readCredential(): Promise<DesktopCredential | undefined>;
  writeCredential(credential: DesktopCredential): Promise<void>;
  clearRevokedPairing(): Promise<void>;
  readCache?(): Promise<DesktopSyncCache | undefined>;
  writeCache?(cache: DesktopSyncCache): Promise<void>;
  removeCache?(): Promise<void>;
  onEnvelope?(envelope: SyncEnvelope, info: { authChanged: boolean }): Promise<boolean | void>;
  onRemoteAuthChange?(): Promise<void>;
  onVaultReset?(): Promise<void>;
  serviceUrl?: string;
  fetch?: typeof fetch;
  createSocket?: (url: string) => DesktopSocket;
  reconnectDelayMs?: (attempt: number) => number;
  now?: () => number;
};

export type SubmitResult =
  | { ok: true; envelope: SyncEnvelope }
  | { ok: false; reason: "conflict" | "unavailable" | "incompatible" };

type SubmitOptions = { authChanged?: boolean; baseSyncRevision?: number };

export type DesktopConnection = {
  init(): Promise<void>;
  getState(): DesktopConnectionState;
  getAppliedSyncRevision(): number;
  hasPendingAuthChange(): boolean;
  pair(code: string): Promise<PairDesktopResult>;
  submit(vault: PersistedVault, options?: SubmitOptions): Promise<SubmitResult>;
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
  let revocation: DesktopConnectionState["revocation"];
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
  let incompatible = false;
  let pendingAuthSubmit: number | undefined;
  let generation = 0;
  let queue = Promise.resolve();

  function enqueue<T>(action: () => Promise<T>): Promise<T> {
    const next = queue.then(action);
    queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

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

  function markIncompatible(): void {
    if (incompatible) {
      return;
    }
    incompatible = true;
    if (reconnectTimer !== undefined) {
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
    }
    disconnectSocket();
    status = "disconnected";
    notify();
  }

  function isCurrentRequest(active: DesktopCredential, requestGeneration: number): boolean {
    return (
      !stopped &&
      !incompatible &&
      !revocationPending() &&
      credential === active &&
      generation === requestGeneration
    );
  }

  function state(): DesktopConnectionState {
    return {
      status,
      ...(revocation === undefined ? {} : { revocation }),
      ...(syncRevision === undefined ? {} : { syncRevision }),
      ...(authRevision === undefined ? {} : { authRevision }),
      ...(cached === undefined ? {} : { cachedAt: cached.cachedAt }),
      ...(conflict === undefined ? {} : { conflict }),
      ...(incompatible ? { incompatible: true } : {}),
    };
  }

  function hasPendingAuthChange(): boolean {
    return (
      cached?.deferred === true ||
      (applied !== undefined && (authRevision ?? 0) > applied.authRevision)
    );
  }

  function revocationPending(): boolean {
    return revocation === "pending";
  }

  async function recordRequiredAuthRevision(revision: number): Promise<void> {
    if (cached === undefined || revision <= cached.envelope.authRevision) {
      return;
    }
    const requiredAuthRevision = Math.max(revision, cached.requiredAuthRevision ?? 0);
    if (requiredAuthRevision === cached.requiredAuthRevision) {
      return;
    }
    const pending = { ...cached, requiredAuthRevision };
    await ports.writeCache?.(pending);
    cached = pending;
  }

  async function revokeForAuthRevision(revision: number): Promise<void> {
    try {
      await recordRequiredAuthRevision(revision);
    } finally {
      // Only a matching credential PUT could explain the notice as our own.
      if (revision > (applied?.authRevision ?? 0) && revision !== pendingAuthSubmit) {
        await ports.onRemoteAuthChange?.();
        notify();
      }
    }
  }

  function scheduleReconnect(): void {
    if (stopped || incompatible || credential === undefined || reconnectTimer !== undefined) {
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

  async function clearRevokedPairing(): Promise<void> {
    generation += 1;
    await ports.clearRevokedPairing();
    credential = undefined;
    revocation = "cleared";
    syncRevision = undefined;
    authRevision = undefined;
    cached = undefined;
    applied = undefined;
    conflict = undefined;
    reconnectAttempts = 0;
    if (reconnectTimer !== undefined) {
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
    }
    setStatus("unpaired");
  }

  function knownSyncRevision(): number {
    return Math.max(applied?.syncRevision ?? 0, cached?.envelope.syncRevision ?? 0);
  }

  function resetVault(
    active: DesktopCredential,
    options: { resetRevision?: number; requestBaseRevision?: number } = {},
  ): Promise<void> {
    return enqueue(async () => {
      if (stopped || incompatible || revocationPending() || credential !== active) {
        return;
      }
      const knownRevision = knownSyncRevision();
      if (
        (options.resetRevision !== undefined && options.resetRevision <= knownRevision) ||
        (options.requestBaseRevision !== undefined && knownRevision > options.requestBaseRevision)
      ) {
        return;
      }
      generation += 1;
      cached = undefined;
      applied = undefined;
      conflict = undefined;
      await ports.onVaultReset?.();
      notify();
    });
  }

  function finishRevocation(active: DesktopCredential): Promise<void> {
    return enqueue(async () => {
      if (!stopped && credential === active && revocationPending()) {
        await clearRevokedPairing();
      }
    });
  }

  function reportConnectionFailure(error: unknown): void {
    console.error("Could not reconcile the Desktop pairing.", error);
    scheduleReconnect();
  }

  async function checkRevocation(response: Response, active: DesktopCredential): Promise<void> {
    if (
      parseSyncError(await readJson(response))?.code !== "not-paired" ||
      stopped ||
      credential !== active ||
      revocationPending()
    ) {
      return;
    }
    revocation = "pending";
    disconnectSocket();
    status = "disconnected";
    notify();
    try {
      await finishRevocation(active);
    } catch (error) {
      reportConnectionFailure(error);
      throw error;
    }
  }

  function connect(): void {
    if (stopped || incompatible || credential === undefined || socket !== undefined) {
      return;
    }
    if (revocationPending()) {
      void finishRevocation(credential).catch(reportConnectionFailure);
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
      if (typeof payload === "object" && payload !== null && "type" in payload) {
        const protocolVersion = "protocolVersion" in payload ? payload.protocolVersion : undefined;
        if (protocolVersion !== SYNC_PROTOCOL_VERSION) {
          markIncompatible();
          return;
        }
      }
      const parsed = parseSyncEvent(payload);
      if (parsed === undefined) {
        return;
      }
      const wasConnected = status === "connected";
      const active = credential;
      if (active === undefined) {
        return;
      }
      const newAuthRevision =
        parsed.type !== "vault-reset" && parsed.authRevision > (authRevision ?? 0);
      syncRevision = Math.max(syncRevision ?? 0, parsed.syncRevision);
      authRevision = Math.max(authRevision ?? 0, parsed.authRevision);
      if (parsed.type === "vault-reset") {
        void resetVault(active, { resetRevision: parsed.syncRevision }).catch((error: unknown) => {
          console.error("Could not clear the reset Desktop vault cache.", error);
        });
        return;
      }
      if (newAuthRevision) {
        void enqueue(async () => {
          if (!stopped && !revocationPending() && credential === active) {
            await revokeForAuthRevision(parsed.authRevision);
          }
        }).catch((error: unknown) => {
          console.error("Could not revoke the older Desktop vault session.", error);
        });
      }
      if (wasConnected) {
        notify();
      } else {
        setStatus("connected");
      }
      if (
        parsed.type === "ready" ||
        cached === undefined ||
        cached.deferred ||
        parsed.syncRevision > cached.envelope.syncRevision ||
        parsed.authRevision > cached.envelope.authRevision
      ) {
        void fetchEnvelope().catch((error: unknown) => {
          console.error("Could not apply the Desktop vault update.", error);
        });
      }
    };
    function connectionLost(): void {
      if (socket !== next) {
        return;
      }
      socket = undefined;
      setStatus("disconnected");
      scheduleReconnect();
      // The WebSocket API does not expose the HTTP status of a rejected upgrade.
      void fetchEnvelope().catch((error: unknown) => {
        console.error("Could not check the Desktop pairing after disconnect.", error);
      });
    }
    next.onclose = connectionLost;
    next.onerror = () => {
      if (socket !== next) {
        return;
      }
      connectionLost();
      try {
        next.close();
      } catch {
        // The socket is already unusable.
      }
    };
    setStatus("connecting");
  }

  async function applyEnvelope(envelope: SyncEnvelope, authChanged: boolean): Promise<void> {
    authRevision = Math.max(authRevision ?? 0, envelope.authRevision);
    const deferred = (await ports.onEnvelope?.(envelope, { authChanged })) === false;
    const cache: DesktopSyncCache = {
      envelope,
      cachedAt: now(),
      ...(authRevision > envelope.authRevision ? { requiredAuthRevision: authRevision } : {}),
      ...(deferred ? { deferred: true } : {}),
    };
    // On restart the cache is treated as already applied, so persist it only after the vault and session.
    await ports.writeCache?.(cache);
    cached = cache;
    if (!deferred) {
      applied = envelope;
    }
    syncRevision = Math.max(syncRevision ?? 0, envelope.syncRevision);
  }

  async function fetchEnvelope(): Promise<void> {
    const active = credential;
    if (stopped || incompatible || revocationPending() || active === undefined) {
      return;
    }
    const requestGeneration = generation;
    const requestBaseRevision = knownSyncRevision();
    let response: Response;
    try {
      response = await request(envelopeUrl(serviceUrl), {
        headers: {
          authorization: `Bearer ${active.token}`,
          [SYNC_PROTOCOL_VERSION_HEADER]: String(SYNC_PROTOCOL_VERSION),
        },
      });
    } catch {
      return;
    }
    if (response.status === 401) {
      await checkRevocation(response, active);
      return;
    }
    if (response.status === 204) {
      const reset = response.headers.get(SYNC_VAULT_RESET_HEADER) === "true";
      if (
        isCurrentRequest(active, requestGeneration) &&
        (reset || cached !== undefined || applied !== undefined)
      ) {
        await resetVault(active, { requestBaseRevision });
      }
      return;
    }
    if (response.status === 426) {
      if (isCurrentRequest(active, requestGeneration)) {
        markIncompatible();
      }
      return;
    }
    if (response.status !== 200) {
      return;
    }
    const parsed = parseSyncEnvelope(await readJson(response));
    if (!parsed.ok) {
      if (
        isCurrentRequest(active, requestGeneration) &&
        (parsed.error.code === "protocol-incompatible" ||
          parsed.error.code === "vault-version-incompatible")
      ) {
        markIncompatible();
      }
      return;
    }
    const { envelope } = parsed;
    await enqueue(async () => {
      if (
        stopped ||
        incompatible ||
        revocationPending() ||
        credential !== active ||
        requestGeneration !== generation ||
        (cached !== undefined && envelope.syncRevision < cached.envelope.syncRevision) ||
        (applied !== undefined && envelope.syncRevision <= applied.syncRevision) ||
        envelope.authRevision === pendingAuthSubmit
      ) {
        return;
      }
      const authChanged =
        cached?.deferred === true ||
        (applied !== undefined && envelope.authRevision > applied.authRevision);
      if (authChanged) {
        authRevision = Math.max(authRevision ?? 0, envelope.authRevision);
        await revokeForAuthRevision(envelope.authRevision);
      }
      await applyEnvelope(envelope, authChanged);
      notify();
    });
  }

  async function load(): Promise<void> {
    try {
      cached = await ports.readCache?.();
    } catch {
      cached = undefined;
    }
    if (cached !== undefined) {
      applied = cached.deferred ? undefined : cached.envelope;
      syncRevision = cached.envelope.syncRevision;
      authRevision = Math.max(cached.envelope.authRevision, cached.requiredAuthRevision ?? 0);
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
    if (hasPendingAuthChange()) {
      await ports.onRemoteAuthChange?.();
    }
    connect();
  }

  function init(): Promise<void> {
    initializing ??= load();
    return initializing;
  }

  async function pair(code: string): Promise<PairDesktopResult> {
    if (revocationPending()) {
      await clearRevokedPairing();
    }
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
      generation += 1;
      credential = granted.data;
      incompatible = false;
      revocation = undefined;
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

  async function submit(vault: PersistedVault, options: SubmitOptions): Promise<SubmitResult> {
    const active = credential;
    if (
      stopped ||
      incompatible ||
      revocationPending() ||
      active === undefined ||
      pendingAuthSubmit !== undefined
    ) {
      return { ok: false, reason: "unavailable" };
    }
    const currentSyncRevision = applied?.syncRevision ?? 0;
    const expectedSyncRevision = options.baseSyncRevision ?? currentSyncRevision;
    if (expectedSyncRevision !== currentSyncRevision) {
      conflict = { expectedSyncRevision, currentSyncRevision };
      notify();
      return { ok: false, reason: "conflict" };
    }
    const body: SyncEnvelope = {
      protocolVersion: SYNC_PROTOCOL_VERSION,
      syncRevision: expectedSyncRevision,
      authRevision: (applied?.authRevision ?? 0) + (options.authChanged ? 1 : 0),
      vault,
    };
    if (options.authChanged) {
      pendingAuthSubmit = body.authRevision;
    }
    try {
      return await sendSubmission(active, body);
    } finally {
      if (options.authChanged) {
        pendingAuthSubmit = undefined;
        if (hasPendingAuthChange() && authRevision === body.authRevision) {
          await enqueue(() => revokeForAuthRevision(body.authRevision));
          await fetchEnvelope();
        }
      }
    }
  }

  async function sendSubmission(
    active: DesktopCredential,
    body: SyncEnvelope,
  ): Promise<SubmitResult> {
    const requestGeneration = generation;
    let response: Response;
    try {
      response = await request(envelopeUrl(serviceUrl), {
        method: "PUT",
        headers: {
          authorization: `Bearer ${active.token}`,
          [SYNC_PROTOCOL_VERSION_HEADER]: String(SYNC_PROTOCOL_VERSION),
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });
    } catch {
      return { ok: false, reason: "unavailable" };
    }
    if (response.status === 401) {
      await checkRevocation(response, active);
      return { ok: false, reason: "unavailable" };
    }
    if (requestGeneration !== generation || credential !== active || revocationPending()) {
      return { ok: false, reason: "unavailable" };
    }
    if (response.status === 409) {
      const error = parseSyncError(await readJson(response));
      if (
        error?.code !== "sync-conflict" ||
        requestGeneration !== generation ||
        credential !== active ||
        revocationPending()
      ) {
        return { ok: false, reason: "unavailable" };
      }
      conflict = {
        expectedSyncRevision: error.expectedSyncRevision,
        currentSyncRevision: error.currentSyncRevision,
      };
      notify();
      return { ok: false, reason: "conflict" };
    }
    if (response.status === 426) {
      markIncompatible();
      return { ok: false, reason: "incompatible" };
    }
    if (response.status !== 200) {
      return { ok: false, reason: "unavailable" };
    }
    const parsed = parseSyncEnvelope(await readJson(response));
    if (!parsed.ok) {
      return { ok: false, reason: "unavailable" };
    }
    const accepted = await enqueue(async () => {
      if (
        stopped ||
        requestGeneration !== generation ||
        revocationPending() ||
        credential !== active
      ) {
        return false;
      }
      if (applied === undefined || parsed.envelope.syncRevision > applied.syncRevision) {
        await applyEnvelope(parsed.envelope, false);
        conflict = undefined;
        notify();
      }
      return true;
    });
    return accepted
      ? { ok: true, envelope: parsed.envelope }
      : { ok: false, reason: "unavailable" };
  }

  return {
    init,
    getState: state,
    getAppliedSyncRevision: () => applied?.syncRevision ?? 0,
    hasPendingAuthChange,
    async pair(code) {
      await init();
      return enqueue(() => pair(code));
    },
    async submit(vault, options = {}) {
      await init();
      const result = await submit(vault, options);
      if (!result.ok && result.reason === "conflict") {
        await fetchEnvelope();
      }
      return result;
    },
    async ensureConnected() {
      await init();
      if (stopped || incompatible || credential === undefined) {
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
