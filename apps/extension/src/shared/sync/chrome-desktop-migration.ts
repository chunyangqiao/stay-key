import { persistedVaultSchema } from "@stay-key/core";

import { chromeVaultSession } from "../session/session-persistence";
import { readPersistedVault, writePersistedVault } from "../vault/vault-storage";
import { readDesktopCredential } from "./desktop-credential";
import { createDesktopMigration, parseDesktopMigrationRecord } from "./desktop-migration";

import type { DesktopMigrationRecord } from "./desktop-migration";
import type { PersistedVault } from "@stay-key/core";

const MIGRATION_RECORD_KEY = "stay-key.desktop-migration";
const BACKUP_VAULT_KEY = "stay-key.vault-before-migration";

async function readRecord(): Promise<DesktopMigrationRecord | undefined> {
  const stored = (await chrome.storage.local.get(MIGRATION_RECORD_KEY))[MIGRATION_RECORD_KEY];
  if (stored === undefined) {
    return undefined;
  }
  const record = parseDesktopMigrationRecord(stored);
  if (record !== undefined) {
    return record;
  }
  console.warn("Discarding an invalid Desktop migration record.");
  await chrome.storage.local.remove(MIGRATION_RECORD_KEY);
  return undefined;
}

async function writeRecord(record: DesktopMigrationRecord): Promise<void> {
  await chrome.storage.local.set({ [MIGRATION_RECORD_KEY]: record });
}

async function readBackup(): Promise<PersistedVault | undefined> {
  const stored = (await chrome.storage.local.get(BACKUP_VAULT_KEY))[BACKUP_VAULT_KEY];
  if (stored === undefined) {
    return undefined;
  }
  const backup = persistedVaultSchema.safeParse(stored);
  return backup.success ? backup.data : undefined;
}

async function writeBackup(vault: PersistedVault): Promise<void> {
  await chrome.storage.local.set({ [BACKUP_VAULT_KEY]: vault });
}

export const chromeDesktopMigration = createDesktopMigration({
  readCredential: readDesktopCredential,
  readVault: readPersistedVault,
  writeVault: writePersistedVault,
  readBackup,
  writeBackup,
  readRecord,
  writeRecord,
  async onVaultReplaced() {
    await chromeVaultSession.lock();
    await chromeVaultSession.hydrate();
  },
});
