import {
  SYNC_PROTOCOL_VERSION,
  SYNC_SERVICE_HOST,
  SYNC_SERVICE_PATHS,
  SYNC_SERVICE_PORT,
  SYNC_WEBSOCKET_PROTOCOL_VERSION_PARAM,
  SYNC_WEBSOCKET_TOKEN_PARAM,
  syncMigrationStatusPath,
} from "@stay-key/protocol";

export const DEFAULT_DESKTOP_SERVICE_URL = `http://${SYNC_SERVICE_HOST}:${String(SYNC_SERVICE_PORT)}`;

function serviceBase(serviceUrl: string): URL {
  return new URL(serviceUrl.endsWith("/") ? serviceUrl : `${serviceUrl}/`);
}

export function pairingUrl(serviceUrl: string): string {
  return new URL(SYNC_SERVICE_PATHS.pairing.slice(1), serviceBase(serviceUrl)).href;
}

export function eventsUrl(serviceUrl: string, token: string): string {
  const url = new URL(SYNC_SERVICE_PATHS.events.slice(1), serviceBase(serviceUrl));
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.search = new URLSearchParams({
    [SYNC_WEBSOCKET_TOKEN_PARAM]: token,
    [SYNC_WEBSOCKET_PROTOCOL_VERSION_PARAM]: String(SYNC_PROTOCOL_VERSION),
  }).toString();
  return url.href;
}

export function migrationUrl(serviceUrl: string): string {
  return new URL(SYNC_SERVICE_PATHS.migration.slice(1), serviceBase(serviceUrl)).href;
}

export function migrationStatusUrl(serviceUrl: string, migrationId: string): string {
  return new URL(syncMigrationStatusPath(migrationId).slice(1), serviceBase(serviceUrl)).href;
}

export function envelopeUrl(serviceUrl: string): string {
  return new URL(SYNC_SERVICE_PATHS.envelope.slice(1), serviceBase(serviceUrl)).href;
}
