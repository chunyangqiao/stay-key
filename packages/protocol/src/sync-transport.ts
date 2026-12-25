import { z } from "zod";

import { SYNC_PROTOCOL_VERSION, SYNC_SERVICE_PATHS } from "./constants.mjs";
import { authRevisionSchema, syncRevisionSchema } from "./sync-revision";

export {
  SYNC_COUNTER_OPERATION_HEADER,
  SYNC_RESET_AUTH_REVISION_HEADER,
  SYNC_RESET_REVISION_HEADER,
  SYNC_SERVICE_HOST,
  SYNC_SERVICE_PATHS,
  SYNC_SERVICE_PORT,
} from "./constants.mjs";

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

const syncEventSchema = z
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
