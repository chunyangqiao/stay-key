export const SYNC_PROTOCOL_VERSION = 3;
export const SYNC_SERVICE_HOST = "127.0.0.1";
export const SYNC_SERVICE_PORT = 58321;
export const SYNC_COUNTER_OPERATION_HEADER = "x-stay-key-counter-operation";
export const SYNC_RESET_REVISION_HEADER = "x-stay-key-reset-revision";
export const SYNC_RESET_AUTH_REVISION_HEADER = "x-stay-key-reset-auth-revision";

export const SYNC_SERVICE_PATHS = Object.freeze({
  health: "/v1/health",
  pairing: "/v1/pairing",
  envelope: "/v1/envelope",
  migration: "/v1/migration",
  events: "/v1/events",
});
