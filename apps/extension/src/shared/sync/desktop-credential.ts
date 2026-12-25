import { syncPairingResultSchema } from "@stay-key/protocol";

import type { SyncPairingResult } from "@stay-key/protocol";

const DESKTOP_CREDENTIAL_KEY = "stay-key.desktop-credential";

export type DesktopCredential = SyncPairingResult;

export async function readDesktopCredential(): Promise<DesktopCredential | undefined> {
  const result = await chrome.storage.local.get(DESKTOP_CREDENTIAL_KEY);
  const stored = result[DESKTOP_CREDENTIAL_KEY];
  if (stored === undefined) {
    return undefined;
  }
  const parsed = syncPairingResultSchema.safeParse(stored);
  if (parsed.success) {
    return parsed.data;
  }
  console.warn("Discarding an invalid Desktop pairing credential.");
  await chrome.storage.local.remove(DESKTOP_CREDENTIAL_KEY);
  return undefined;
}

export async function writeDesktopCredential(credential: DesktopCredential): Promise<void> {
  await chrome.storage.local.set({ [DESKTOP_CREDENTIAL_KEY]: credential });
}

export async function removeDesktopCredential(): Promise<void> {
  await chrome.storage.local.remove(DESKTOP_CREDENTIAL_KEY);
}
