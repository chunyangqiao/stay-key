import { z } from "zod";

const PREFERENCES_KEY = "stay-key.preferences";

const preferencesSchema = z
  .object({
    listMaskEnabled: z.boolean(),
    currentSiteSegmentEnabled: z.boolean(),
  })
  .strict();

export type ExtensionPreferences = z.infer<typeof preferencesSchema>;

export async function readPreferences(): Promise<ExtensionPreferences | undefined> {
  const stored = (await chrome.storage.local.get(PREFERENCES_KEY))[PREFERENCES_KEY];
  const parsed = preferencesSchema.safeParse(stored);
  return parsed.success ? parsed.data : undefined;
}

export async function writePreferences(preferences: ExtensionPreferences): Promise<void> {
  await chrome.storage.local.set({ [PREFERENCES_KEY]: preferences });
}
