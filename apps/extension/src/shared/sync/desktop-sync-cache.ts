import { authRevisionSchema, syncEnvelopeSchema } from "@stay-key/protocol";
import { z } from "zod";

export const desktopSyncCacheSchema = z
  .object({
    envelope: syncEnvelopeSchema,
    cachedAt: z.number().finite(),
    requiredAuthRevision: authRevisionSchema.optional(),
    deferred: z.literal(true).optional(),
  })
  .strict();

export type DesktopSyncCache = z.infer<typeof desktopSyncCacheSchema>;

export function parseDesktopSyncCache(value: unknown): DesktopSyncCache | undefined {
  const result = desktopSyncCacheSchema.safeParse(value);
  return result.success ? result.data : undefined;
}
