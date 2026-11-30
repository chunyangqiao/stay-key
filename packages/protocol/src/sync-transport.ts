import { z } from "zod";

import { authRevisionSchema, syncRevisionSchema } from "./sync-revision";

import type { SYNC_PROTOCOL_VERSION } from "./sync-envelope";

export const SYNC_SERVICE_HOST = "127.0.0.1";
export const SYNC_SERVICE_PORT = 58321;

export const SYNC_SERVICE_PATHS = {
  health: "/v1/health",
  pairing: "/v1/pairing",
  envelope: "/v1/envelope",
  migration: "/v1/migration",
  events: "/v1/events",
} as const;

export const SYNC_WEBSOCKET_TOKEN_PARAM = "token";

export function syncMigrationStatusPath(migrationId: string): string {
  return `${SYNC_SERVICE_PATHS.migration}/${encodeURIComponent(migrationId)}`;
}

export type SyncServiceHealth = {
  protocolVersion: typeof SYNC_PROTOCOL_VERSION;
};

export const syncEventSchema = z
  .object({
    type: z.enum(["ready", "envelope-updated"]),
    syncRevision: syncRevisionSchema,
    authRevision: authRevisionSchema,
  })
  .strict();

export type SyncEvent = z.infer<typeof syncEventSchema>;

export function parseSyncEvent(value: unknown): SyncEvent | undefined {
  const result = syncEventSchema.safeParse(value);
  return result.success ? result.data : undefined;
}
