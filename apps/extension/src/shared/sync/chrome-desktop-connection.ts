import { chromeSessionStorage, chromeVaultSession } from "../session/session-persistence";
import {
  clearPersistedVault,
  readPersistedVault,
  writePersistedVault,
} from "../vault/vault-storage";
import {
  readMigrationRecord,
  removeMigrationRecord,
  withDesktopMigration,
  writeMigratedVault,
} from "./chrome-desktop-migration";
import {
  readDesktopSyncCache,
  removeDesktopSyncCache,
  writeDesktopSyncCache,
} from "./chrome-sync-cache";
import { createDesktopConnection } from "./desktop-connection";
import {
  readDesktopCredential,
  removeDesktopCredential,
  writeDesktopCredential,
} from "./desktop-credential";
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
  const writeVault = () =>
    record === undefined
      ? writeMigratedVault(envelope.vault, { status: "completed", source: "desktop" })
      : writePersistedVault(envelope.vault);
  if (info.authChanged) {
    await chromeVaultSession.lock(writeVault);
  } else {
    await chromeSessionStorage.runExclusive(writeVault);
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
    clearRevokedPairing: () =>
      withDesktopMigration(async () => {
        const record = await readMigrationRecord();
        await chromeVaultSession.lock(
          record?.status === "completed" ? clearPersistedVault : undefined,
        );
        await chromeVaultSession.hydrate();
        await removeDesktopSyncCache();
        await removeMigrationRecord();
        // Keep the credential until cleanup completes so a retry can confirm revocation again.
        await removeDesktopCredential();
      }),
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
