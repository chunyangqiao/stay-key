import { parseDesktopSyncCache } from "./desktop-sync-cache";

import type { DesktopSyncCache } from "./desktop-sync-cache";

const SYNC_CACHE_KEY = "stay-key.sync-cache";

export async function readDesktopSyncCache(): Promise<DesktopSyncCache | undefined> {
  const stored = (await chrome.storage.local.get(SYNC_CACHE_KEY))[SYNC_CACHE_KEY];
  if (stored === undefined) {
    return undefined;
  }
  const cache = parseDesktopSyncCache(stored);
  if (cache !== undefined) {
    return cache;
  }
  console.warn("Discarding an invalid Desktop sync cache.");
  await chrome.storage.local.remove(SYNC_CACHE_KEY);
  return undefined;
}

export async function writeDesktopSyncCache(cache: DesktopSyncCache): Promise<void> {
  await chrome.storage.local.set({ [SYNC_CACHE_KEY]: cache });
}

export async function removeDesktopSyncCache(): Promise<void> {
  await chrome.storage.local.remove(SYNC_CACHE_KEY);
}
