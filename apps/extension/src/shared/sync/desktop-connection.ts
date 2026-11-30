import {
  SYNC_SERVICE_HOST,
  SYNC_SERVICE_PATHS,
  SYNC_SERVICE_PORT,
  SYNC_WEBSOCKET_TOKEN_PARAM,
  normalizePairingCode,
  parsePairingError,
  parseSyncEvent,
  syncPairingResultSchema,
} from "@stay-key/protocol";

import type { DesktopCredential } from "./desktop-credential";
import type { PairDesktopResult } from "@stay-key/ui/client";

const MAX_RECONNECT_DELAY_MS = 30_000;
const DEFAULT_DESKTOP_SERVICE_URL = `http://${SYNC_SERVICE_HOST}:${String(SYNC_SERVICE_PORT)}`;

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
};

export type DesktopConnectionPorts = {
  readCredential(): Promise<DesktopCredential | undefined>;
  writeCredential(credential: DesktopCredential): Promise<void>;
  serviceUrl?: string;
  fetch?: typeof fetch;
  createSocket?: (url: string) => DesktopSocket;
  reconnectDelayMs?: (attempt: number) => number;
};

export type DesktopConnection = {
  init(): Promise<void>;
  getState(): DesktopConnectionState;
  pair(code: string): Promise<PairDesktopResult>;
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

  async function load(): Promise<void> {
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
    async ensureConnected() {
      await init();
      if (stopped || credential === undefined) {
        return;
      }
      if (reconnectTimer !== undefined) {
        clearTimeout(reconnectTimer);
        reconnectTimer = undefined;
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

function serviceBase(serviceUrl: string): URL {
  return new URL(serviceUrl.endsWith("/") ? serviceUrl : `${serviceUrl}/`);
}

function pairingUrl(serviceUrl: string): string {
  return new URL(SYNC_SERVICE_PATHS.pairing.slice(1), serviceBase(serviceUrl)).href;
}

function eventsUrl(serviceUrl: string, token: string): string {
  const url = new URL(SYNC_SERVICE_PATHS.events.slice(1), serviceBase(serviceUrl));
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.search = new URLSearchParams({ [SYNC_WEBSOCKET_TOKEN_PARAM]: token }).toString();
  return url.href;
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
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
