import { persistedVaultSchema } from "@stay-key/core";

import { chromeVaultSession } from "../session/session-persistence";
import { VAULT_STORAGE_KEY, clearPersistedVault, readPersistedVault } from "../vault/vault-storage";
import { removeDesktopSyncCache } from "./chrome-sync-cache";
import { readDesktopCredential } from "./desktop-credential";
import { createDesktopMigration, parseDesktopMigrationRecord } from "./desktop-migration";
import { clearPendingUnlockCounters } from "./unlock-counters";

import type { DesktopMigrationRecord } from "./desktop-migration";
import type { PersistedVault } from "@stay-key/core";

const MIGRATION_RECORD_KEY = "stay-key.desktop-migration";
const DESKTOP_OWNED_KEY = "stay-key.desktop-owned-vault";
const BACKUP_VAULT_KEY = "stay-key.vault-before-migration";
const RESET_TOMBSTONE_KEY = "stay-key.vault-reset";

export async function isDesktopOwnedVault(): Promise<boolean> {
  const stored = (await chrome.storage.local.get(DESKTOP_OWNED_KEY))[DESKTOP_OWNED_KEY];
  return stored === true;
}

export async function readMigrationRecord(): Promise<DesktopMigrationRecord | undefined> {
  const stored = (await chrome.storage.local.get(MIGRATION_RECORD_KEY))[MIGRATION_RECORD_KEY];
  if (stored === undefined) {
    return (await isDesktopOwnedVault()) ? { status: "completed", source: "desktop" } : undefined;
  }
  const record = parseDesktopMigrationRecord(stored);
  if (record !== undefined) {
    return record;
  }
  console.warn("Discarding an invalid Desktop migration record.");
  await chrome.storage.local.remove(MIGRATION_RECORD_KEY);
  return (await isDesktopOwnedVault()) ? { status: "completed", source: "desktop" } : undefined;
}

async function writeMigrationRecord(record: DesktopMigrationRecord): Promise<void> {
  await chrome.storage.local.set({
    [MIGRATION_RECORD_KEY]: record,
    [DESKTOP_OWNED_KEY]: record.status === "completed",
  });
}

export async function writeMigratedVault(
  vault: PersistedVault,
  record: DesktopMigrationRecord,
): Promise<void> {
  await chrome.storage.local.set({
    [VAULT_STORAGE_KEY]: vault,
    [MIGRATION_RECORD_KEY]: record,
    [DESKTOP_OWNED_KEY]: record.status === "completed",
  });
}

export async function removeMigrationRecord(): Promise<void> {
  await chrome.storage.local.remove(MIGRATION_RECORD_KEY);
  await chrome.storage.local.remove(DESKTOP_OWNED_KEY);
}

export async function clearMigrationBackup(): Promise<void> {
  await chrome.storage.local.remove(BACKUP_VAULT_KEY);
}

export async function declineDesktopMigration(): Promise<void> {
  await writeMigrationRecord({ status: "failed", reason: "declined" });
}

export function withDesktopMigration<T>(action: () => Promise<T>): Promise<T> {
  return navigator.locks.request(MIGRATION_RECORD_KEY, action);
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

export async function retainMigrationBackup(vault: PersistedVault): Promise<void> {
  if ((await readBackup()) === undefined) {
    await writeBackup(vault);
  }
}

export function createChromeDesktopMigration(serviceUrl?: string) {
  return createDesktopMigration({
    runExclusive: withDesktopMigration,
    readCredential: readDesktopCredential,
    readVault: readPersistedVault,
    replaceVault: writeMigratedVault,
    readBackup,
    writeBackup,
    readRecord: readMigrationRecord,
    writeRecord: writeMigrationRecord,
    clearPendingCounters: clearPendingUnlockCounters,
    async onVaultReset(state) {
      const migration = await readMigrationRecord();
      if (migration?.status === "completed" || (await isDesktopOwnedVault())) {
        await chrome.storage.local.set({
          [RESET_TOMBSTONE_KEY]: state ?? { syncRevision: 0, authRevision: 0 },
        });
        await chromeVaultSession.lock(clearPersistedVault);
        await chromeVaultSession.hydrate();
        await removeDesktopSyncCache();
        await clearPendingUnlockCounters();
        await clearMigrationBackup();
        await removeMigrationRecord();
        await chrome.storage.local.remove(RESET_TOMBSTONE_KEY);
        return;
      }
      await declineDesktopMigration();
      await removeDesktopSyncCache();
      await clearPendingUnlockCounters();
      await clearMigrationBackup();
    },
    async onVaultReplaced() {
      await chromeVaultSession.lock();
      await chromeVaultSession.hydrate();
    },
    ...(serviceUrl === undefined ? {} : { serviceUrl }),
  });
}

export const chromeDesktopMigration = createChromeDesktopMigration();
