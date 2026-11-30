import { z } from "zod";

import { PERSISTED_VAULT_VERSION } from "./constants";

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

export const cipherBlobSchema = z.object({ iv: z.string(), ciphertext: z.string() });

export const persistedVaultSchema = z.object({
  version: z.literal(PERSISTED_VAULT_VERSION),
  masterSalt: z.string(),
  recoverySalt: z.string(),
  recoveryQuestion: z.string(),
  wrappedDekByMaster: cipherBlobSchema,
  wrappedDekByRecovery: cipherBlobSchema,
  payload: cipherBlobSchema,
  masterFailCount: z.number(),
  masterCooldownUntil: z.number().optional(),
  recoveryFailCount: z.number(),
  recoveryCooldownUntil: z.number().optional(),
  settings: vaultSettingsSchema,
});
