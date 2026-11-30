import type { SYNC_PROTOCOL_VERSION } from "./sync-envelope";

export const SYNC_SERVICE_HOST = "127.0.0.1";
export const SYNC_SERVICE_PORT = 58321;

export const SYNC_SERVICE_PATHS = {
  health: "/v1/health",
  pairing: "/v1/pairing",
  envelope: "/v1/envelope",
  events: "/v1/events",
} as const;

export const SYNC_WEBSOCKET_TOKEN_PARAM = "token";

export type SyncServiceHealth = {
  protocolVersion: typeof SYNC_PROTOCOL_VERSION;
};

export type SyncEvent = {
  type: "ready" | "envelope-updated";
  syncRevision: number;
  authRevision: number;
};
