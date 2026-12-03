import { z } from "zod";

import { SYNC_PROTOCOL_VERSION } from "./sync-envelope";
import { authRevisionSchema, syncRevisionSchema } from "./sync-revision";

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
export const SYNC_WEBSOCKET_PROTOCOL_VERSION_PARAM = "protocolVersion";
export const SYNC_PROTOCOL_VERSION_HEADER = "x-stay-key-protocol-version";
export const SYNC_VAULT_RESET_HEADER = "x-stay-key-vault-reset";

export function syncMigrationStatusPath(migrationId: string): string {
  return `${SYNC_SERVICE_PATHS.migration}/${encodeURIComponent(migrationId)}`;
}

export type SyncServiceHealth = {
  protocolVersion: typeof SYNC_PROTOCOL_VERSION;
};

export const syncEventSchema = z
  .object({
    protocolVersion: z.literal(SYNC_PROTOCOL_VERSION),
    type: z.enum(["ready", "envelope-updated", "vault-reset"]),
    syncRevision: syncRevisionSchema,
    authRevision: authRevisionSchema,
  })
  .strict();

export type SyncEvent = z.infer<typeof syncEventSchema>;

export function parseSyncEvent(value: unknown): SyncEvent | undefined {
  const result = syncEventSchema.safeParse(value);
  return result.success ? result.data : undefined;
}
