import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import { createSerialQueue } from "./serial-queue";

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

export const DEFAULT_DESKTOP_PREFERENCES: DesktopPreferences = {
  listMaskEnabled: true,
  currentSiteSegmentEnabled: true,
};

export type PreferencesStorage = {
  read(): Promise<DesktopPreferences>;
  update(patch: Partial<DesktopPreferences>): Promise<DesktopPreferences>;
};

export function createPreferencesStorage(filePath: string): PreferencesStorage {
  const tempPath = `${filePath}.tmp`;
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

  async function replace(preferences: DesktopPreferences): Promise<void> {
    try {
      await mkdir(path.dirname(filePath), { recursive: true });
      const handle = await open(tempPath, "w", 0o600);
      try {
        await handle.writeFile(JSON.stringify(preferences), "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(tempPath, filePath);
    } catch (error) {
      await rm(tempPath, { force: true });
      throw error;
    }
  }

  return {
    read: load,
    update(patch) {
      return serialize(async () => {
        const next = { ...(await load()), ...patch };
        await replace(next);
        return next;
      });
    },
  };
}
