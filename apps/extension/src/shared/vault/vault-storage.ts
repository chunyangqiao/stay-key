import { persistedVaultSchema } from "@stay-key/core";

import type { PersistedVault, VaultStorage } from "@stay-key/core";

export const VAULT_STORAGE_KEY = "stay-key.vault";

export async function readPersistedVault(): Promise<PersistedVault | undefined> {
  const result = await chrome.storage.local.get(VAULT_STORAGE_KEY);
  const value: unknown = result[VAULT_STORAGE_KEY];
  if (value === undefined) {
    return undefined;
  }
  const vault = persistedVaultSchema.safeParse(value);
  if (!vault.success) {
    throw new Error("保险库文件已损坏，无法读取。");
  }
  return vault.data;
}

export async function writePersistedVault(vault: PersistedVault): Promise<void> {
  await chrome.storage.local.set({ [VAULT_STORAGE_KEY]: vault });
}

export async function clearPersistedVault(): Promise<void> {
  await chrome.storage.local.remove(VAULT_STORAGE_KEY);
}

export const chromeVaultStorage: VaultStorage = {
  read: readPersistedVault,
  write: writePersistedVault,
  clear: clearPersistedVault,
};
