import { chromeVaultSession } from "../session/session-persistence";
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
): Promise<void> {
  const record = await readMigrationRecord();
  const current = await readPersistedVault();
  if (record === undefined && current !== undefined) {
    return;
  }
  if (record !== undefined && record.status !== "completed") {
    return;
  }
  if (
    !info.authChanged &&
    current !== undefined &&
    vaultFingerprint(current) === vaultFingerprint(envelope.vault)
  ) {
    return;
  }
  await writePersistedVault(envelope.vault);
  if (record === undefined) {
    await writeMigrationRecord({ status: "completed", source: "desktop" });
  }
  if (info.authChanged) {
    await chromeVaultSession.lock();
    await chromeVaultSession.hydrate();
  } else if (chromeVaultSession.getState().unlocked) {
    await chromeVaultSession.applyRemoteVault(envelope.vault);
  } else {
    await chromeVaultSession.hydrate();
  }
}

export function createChromeDesktopConnection(serviceUrl?: string) {
  return createDesktopConnection({
    readCredential: readDesktopCredential,
    writeCredential: writeDesktopCredential,
    readCache: readDesktopSyncCache,
    writeCache: writeDesktopSyncCache,
    removeCache: removeDesktopSyncCache,
    onEnvelope: applyEnvelope,
    ...(serviceUrl === undefined ? {} : { serviceUrl }),
  });
}

export const chromeDesktopConnection = createChromeDesktopConnection();
