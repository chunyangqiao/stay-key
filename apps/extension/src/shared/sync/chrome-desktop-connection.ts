import { chromeSessionStorage, chromeVaultSession } from "../session/session-persistence";
import { readPersistedVault, writePersistedVault } from "../vault/vault-storage";
import { readMigrationRecord, writeMigrationRecord } from "./chrome-desktop-migration";
import {
  readDesktopSyncCache,
  removeDesktopSyncCache,
  writeDesktopSyncCache,
} from "./chrome-sync-cache";
import { createDesktopConnection } from "./desktop-connection";
import { readDesktopCredential, writeDesktopCredential } from "./desktop-credential";
import { vaultFingerprint } from "./vault-fingerprint";

import type { SyncEnvelope } from "@stay-key/protocol";

async function applyEnvelope(
  envelope: SyncEnvelope,
  info: { authChanged: boolean },
): Promise<boolean> {
  const record = await readMigrationRecord();
  const current = await readPersistedVault();
  if (record === undefined && current !== undefined) {
    return false;
  }
  if (record !== undefined && record.status !== "completed") {
    return false;
  }
  if (
    !info.authChanged &&
    current !== undefined &&
    vaultFingerprint(current) === vaultFingerprint(envelope.vault)
  ) {
    return true;
  }
  const writeVault = () => writePersistedVault(envelope.vault);
  if (info.authChanged) {
    await chromeVaultSession.lock(writeVault);
  } else {
    await chromeSessionStorage.runExclusive(writeVault);
  }
  if (record === undefined) {
    await writeMigrationRecord({ status: "completed", source: "desktop" });
  }
  if (chromeVaultSession.getState().unlocked) {
    await chromeVaultSession.applyRemoteVault(envelope.vault);
  } else {
    await chromeVaultSession.hydrate();
  }
  return true;
}

export function createChromeDesktopConnection(serviceUrl?: string) {
  return createDesktopConnection({
    readCredential: readDesktopCredential,
    writeCredential: writeDesktopCredential,
    readCache: readDesktopSyncCache,
    writeCache: writeDesktopSyncCache,
    removeCache: removeDesktopSyncCache,
    onEnvelope: applyEnvelope,
    async onRemoteAuthChange() {
      if ((await readMigrationRecord())?.status === "completed") {
        await chromeVaultSession.lock();
      }
    },
    ...(serviceUrl === undefined ? {} : { serviceUrl }),
  });
}

export const chromeDesktopConnection = createChromeDesktopConnection();
