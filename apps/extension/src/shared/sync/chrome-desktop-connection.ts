import { vaultFingerprint } from "@stay-key/core";
import { z } from "zod";

import { chromeSessionStorage, chromeVaultSession } from "../session/session-persistence";
import {
  clearPersistedVault,
  readPersistedVault,
  writePersistedVault,
} from "../vault/vault-storage";
import {
  clearMigrationBackup,
  declineDesktopMigration,
  isDesktopOwnedVault,
  readMigrationRecord,
  removeMigrationRecord,
  retainMigrationBackup,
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
import {
  clearAppliedPendingUnlockCounters,
  clearPendingUnlockCounters,
  markPendingUnlockCountersUnapplied,
  mergePendingUnlockCounters,
  readPendingUnlockCounters,
  rebasePendingUnlockCounters,
  removePendingUnlockCounters,
  reconcilePendingUnlockCounters,
  updatePendingUnlockCounters,
} from "./unlock-counters";

import type { SyncEnvelope } from "@stay-key/protocol";

const RESET_TOMBSTONE_KEY = "stay-key.vault-reset";
const REQUIRED_AUTH_REVISION_KEY = "stay-key.required-auth-revision";
const resetTombstoneSchema = z
  .object({
    syncRevision: z.number().int().nonnegative(),
    authRevision: z.number().int().nonnegative(),
  })
  .strict();

async function applyEnvelope(
  envelope: SyncEnvelope,
  info: { authChanged: boolean },
): Promise<boolean> {
  const record = await readMigrationRecord();
  const current = await readPersistedVault();
  const desktopOwned = record?.status === "completed" || (await isDesktopOwnedVault());
  const canAdoptDesktop = record?.status === "failed" && record.reason === "declined";
  if (record === undefined && current !== undefined && !desktopOwned) {
    return false;
  }
  if (!desktopOwned && record !== undefined && !canAdoptDesktop) {
    return false;
  }
  if (
    !canAdoptDesktop &&
    !info.authChanged &&
    current !== undefined &&
    vaultFingerprint(current) === vaultFingerprint(envelope.vault)
  ) {
    return true;
  }
  const writeVault = async () => {
    if (canAdoptDesktop && current !== undefined) {
      await retainMigrationBackup(current);
    }
    const restoreMigrationRecord =
      record === undefined || canAdoptDesktop || (desktopOwned && record.status !== "completed");
    return restoreMigrationRecord
      ? writeMigratedVault(envelope.vault, { status: "completed", source: "desktop" })
      : writePersistedVault(envelope.vault);
  };
  await markPendingUnlockCountersUnapplied();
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

async function clearSyncedVault(
  mode: "revoked" | "reset",
  resetState?: { syncRevision: number; authRevision: number },
): Promise<void> {
  await withDesktopMigration(async () => {
    if (mode === "reset" && resetState !== undefined) {
      await chrome.storage.local.set({ [RESET_TOMBSTONE_KEY]: resetState });
    }
    const record = await readMigrationRecord();
    const current = await readPersistedVault();
    const cache = await readDesktopSyncCache();
    const completed =
      record?.status === "completed" ||
      (await isDesktopOwnedVault()) ||
      (current !== undefined &&
        cache !== undefined &&
        vaultFingerprint(current) === vaultFingerprint(cache.envelope.vault));
    await chromeVaultSession.lock(completed ? clearPersistedVault : undefined);
    await chromeVaultSession.hydrate();
    await removeDesktopSyncCache();
    await clearPendingUnlockCounters();
    if (completed || mode === "revoked") {
      await removeMigrationRecord();
    } else if (record !== undefined || current !== undefined) {
      await declineDesktopMigration();
    }
    if (mode === "reset") {
      await clearMigrationBackup();
      await chrome.storage.local.remove(RESET_TOMBSTONE_KEY);
    }
  });
}

async function ensureResetCleanup(): Promise<void> {
  const stored = (await chrome.storage.local.get(RESET_TOMBSTONE_KEY))[RESET_TOMBSTONE_KEY];
  if (stored === undefined) {
    return;
  }
  const parsed = resetTombstoneSchema.safeParse(stored);
  if (!parsed.success) {
    await chrome.storage.local.remove(RESET_TOMBSTONE_KEY);
    return;
  }
  await clearSyncedVault("reset", parsed.data);
}

async function clearForPair(): Promise<void> {
  await withDesktopMigration(async () => {
    const record = await readMigrationRecord();
    const completed = record?.status === "completed" || (await isDesktopOwnedVault());
    await chromeVaultSession.lock(completed ? clearPersistedVault : undefined);
    await chromeVaultSession.hydrate();
    await removeDesktopSyncCache();
    await clearPendingUnlockCounters();
    if (completed) {
      await removeMigrationRecord();
    }
  });
}

export function createChromeDesktopConnection(serviceUrl?: string) {
  return createDesktopConnection({
    readCredential: readDesktopCredential,
    writeCredential: writeDesktopCredential,
    clearRevokedPairing: async () => {
      await clearSyncedVault("revoked");
      // Keep the credential until cleanup completes so a retry can confirm revocation again.
      await removeDesktopCredential();
    },
    readCache: async () => {
      await ensureResetCleanup();
      return readDesktopSyncCache();
    },
    writeCache: writeDesktopSyncCache,
    removeCache: removeDesktopSyncCache,
    async readRequiredAuthRevision() {
      const stored = (await chrome.storage.local.get(REQUIRED_AUTH_REVISION_KEY))[
        REQUIRED_AUTH_REVISION_KEY
      ];
      return typeof stored === "number" && Number.isInteger(stored) && stored >= 0
        ? stored
        : undefined;
    },
    async writeRequiredAuthRevision(revision) {
      await chrome.storage.local.set({ [REQUIRED_AUTH_REVISION_KEY]: revision });
    },
    async clearRequiredAuthRevision() {
      await chrome.storage.local.remove(REQUIRED_AUTH_REVISION_KEY);
    },
    onEnvelope: applyEnvelope,
    async reconcileEnvelope(envelope) {
      const [pending] = await readPendingUnlockCounters();
      if (pending === undefined) {
        return undefined;
      }
      const reconciled = reconcilePendingUnlockCounters(
        pending,
        envelope.vault,
        envelope.syncRevision,
        envelope.authRevision,
      );
      if (reconciled === undefined) {
        await removePendingUnlockCounters(pending.id);
        return undefined;
      }
      if (reconciled !== pending) {
        await updatePendingUnlockCounters(pending.id, reconciled);
      }
      return {
        envelope: {
          ...envelope,
          vault: mergePendingUnlockCounters(envelope.vault, reconciled),
        },
        operationId: reconciled.id,
        clear: () => removePendingUnlockCounters(pending.id),
      };
    },
    hasPendingReconciliation: async () => (await readPendingUnlockCounters()).length > 0,
    async onRemoteAuthChange() {
      if ((await readMigrationRecord())?.status === "completed" || (await isDesktopOwnedVault())) {
        await chromeVaultSession.lock();
      }
    },
    onVaultReset: (state) => clearSyncedVault("reset", state),
    onLocalSubmit: clearAppliedPendingUnlockCounters,
    async onCounterOperationAck(operationId, envelope) {
      await removePendingUnlockCounters(operationId);
      await rebasePendingUnlockCounters(
        envelope.vault,
        envelope.syncRevision,
        envelope.authRevision,
      );
    },
    onPair: clearForPair,
    ...(serviceUrl === undefined ? {} : { serviceUrl }),
  });
}

export const chromeDesktopConnection = createChromeDesktopConnection();
