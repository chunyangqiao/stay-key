import { createVaultSession } from "@stay-key/core";

import { readPersistedVault } from "../vault/vault-storage";

import type { VaultSessionStorage } from "@stay-key/core";

const SESSION_KEY = "stay-key.unlocked-session";

function unlockTime(record: unknown): number | undefined {
  if (
    typeof record === "object" &&
    record !== null &&
    "unlockedAt" in record &&
    typeof record.unlockedAt === "number" &&
    Number.isFinite(record.unlockedAt)
  ) {
    return record.unlockedAt;
  }
  return undefined;
}

export const chromeSessionStorage: VaultSessionStorage = {
  runExclusive: (action) => navigator.locks.request(SESSION_KEY, action),
  async read() {
    const result = await chrome.storage.session.get(SESSION_KEY);
    const record = result[SESSION_KEY];
    if (record === undefined) {
      return undefined;
    }
    if (
      typeof record === "object" &&
      record !== null &&
      "dekRaw" in record &&
      typeof record.dekRaw === "string" &&
      "lastActivityAt" in record &&
      typeof record.lastActivityAt === "number" &&
      Number.isFinite(record.lastActivityAt)
    ) {
      return {
        dekRaw: record.dekRaw,
        lastActivityAt: record.lastActivityAt,
        unlockedAt: unlockTime(record),
        sessionId:
          "sessionId" in record && typeof record.sessionId === "string"
            ? record.sessionId
            : undefined,
      };
    }
    console.warn("Discarding an invalid unlocked vault session.");
    await chrome.storage.session.remove(SESSION_KEY);
    return undefined;
  },
  async write(record) {
    await chrome.storage.session.set({ [SESSION_KEY]: record });
  },
  async clear() {
    await chrome.storage.session.remove(SESSION_KEY);
  },
};

export const chromeVaultSession = createVaultSession(chromeSessionStorage, readPersistedVault);

export function watchChromeSessionRemoval(
  onRemoval: (unlockedAt: number | undefined) => void,
): () => void {
  const listener = (changes: Record<string, chrome.storage.StorageChange>) => {
    const change = changes[SESSION_KEY];
    if (change?.oldValue !== undefined && change.newValue === undefined) {
      onRemoval(unlockTime(change.oldValue));
    }
  };
  chrome.storage.session.onChanged.addListener(listener);
  return () => {
    chrome.storage.session.onChanged.removeListener(listener);
  };
}

export function watchChromeSystemLock(onLock: () => void): () => void {
  const listener = (state: "active" | "idle" | "locked") => {
    if (state === "locked") {
      onLock();
    }
  };
  chrome.idle.onStateChanged.addListener(listener);
  return () => {
    chrome.idle.onStateChanged.removeListener(listener);
  };
}
