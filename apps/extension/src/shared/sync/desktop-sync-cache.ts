import { syncEnvelopeSchema } from "@stay-key/protocol";
import { z } from "zod";

import type { SyncEnvelope } from "@stay-key/protocol";

export const desktopSyncCacheSchema = z
  .object({
    envelope: syncEnvelopeSchema,
    cachedAt: z.number().finite(),
  })
  .strict();

export type DesktopSyncCache = {
  envelope: SyncEnvelope;
  cachedAt: number;
};

export function parseDesktopSyncCache(value: unknown): DesktopSyncCache | undefined {
  const result = desktopSyncCacheSchema.safeParse(value);
  return result.success ? result.data : undefined;
}
