export const SYNC_PROTOCOL_VERSION = 2;
export const SYNC_SERVICE_HOST = "127.0.0.1";
export const SYNC_SERVICE_PORT = 58321;

export const SYNC_SERVICE_PATHS = Object.freeze({
  health: "/v1/health",
  pairing: "/v1/pairing",
  envelope: "/v1/envelope",
  migration: "/v1/migration",
  events: "/v1/events",
});
