import { readFile } from "node:fs/promises";

import {
  createSerialQueue,
  DEFAULT_CURRENT_SITE_SEGMENT_ENABLED,
  DEFAULT_LIST_MASK_ENABLED,
} from "@stay-key/core";
import { z } from "zod";

import { writeFileAtomic } from "./atomic-file";

const windowBoundsSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
});

const desktopPreferencesSchema = z.object({
  listMaskEnabled: z.boolean(),
  currentSiteSegmentEnabled: z.boolean(),
  windowBounds: windowBoundsSchema.optional(),
  lastPage: z.string().optional(),
});

export type WindowBounds = z.infer<typeof windowBoundsSchema>;
export type DesktopPreferences = z.infer<typeof desktopPreferencesSchema>;

const DEFAULT_DESKTOP_PREFERENCES: DesktopPreferences = {
  listMaskEnabled: DEFAULT_LIST_MASK_ENABLED,
  currentSiteSegmentEnabled: DEFAULT_CURRENT_SITE_SEGMENT_ENABLED,
};

export type PreferencesStorage = {
  read(): Promise<DesktopPreferences>;
  update(patch: Partial<DesktopPreferences>): Promise<DesktopPreferences>;
};

export function createPreferencesStorage(filePath: string): PreferencesStorage {
  const serialize = createSerialQueue();

  async function load(): Promise<DesktopPreferences> {
    let contents: string;
    try {
      contents = await readFile(filePath, "utf8");
    } catch {
      return { ...DEFAULT_DESKTOP_PREFERENCES };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(contents);
    } catch {
      return { ...DEFAULT_DESKTOP_PREFERENCES };
    }
    const preferences = desktopPreferencesSchema.safeParse(parsed);
    // Preferences are cosmetic; a corrupt file must never block the vault.
    return preferences.success ? preferences.data : { ...DEFAULT_DESKTOP_PREFERENCES };
  }

  return {
    read: load,
    update(patch) {
      return serialize(async () => {
        const next = { ...(await load()), ...patch };
        await writeFileAtomic(filePath, JSON.stringify(next));
        return next;
      });
    },
  };
}
