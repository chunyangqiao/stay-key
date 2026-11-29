import { z } from "zod";

export const vaultEntrySchema = z.object({
  id: z.string(),
  host: z.string(),
  username: z.string(),
  password: z.string(),
  tags: z.array(z.string()),
  updatedAt: z.string(),
});

export const vaultSettingsSchema = z.object({
  idleLockMs: z.number(),
  clipboardClearMs: z.number(),
  listMaskEnabled: z.boolean().optional(),
  currentSiteSegmentEnabled: z.boolean().optional(),
});
