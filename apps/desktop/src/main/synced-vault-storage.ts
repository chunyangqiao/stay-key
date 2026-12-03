import { SYNC_PROTOCOL_VERSION } from "@stay-key/protocol";

import type { EnvelopeStorage } from "./envelope-storage";
import type { PersistedVault, VaultStorage } from "@stay-key/core";
import type { SyncEnvelope } from "@stay-key/protocol";

export type SyncedVaultStorage = VaultStorage & {
  withAuthRevisionBump<T>(action: () => Promise<T>): Promise<T>;
};

export type SyncedVaultStorageOptions = {
  storage: EnvelopeStorage;
  vaultStorage: VaultStorage;
};

/** The caller must serialize each read/modify/write with the sync service. */
export function createSyncedVaultStorage(options: SyncedVaultStorageOptions): SyncedVaultStorage {
  const { storage, vaultStorage } = options;
  let bumpAuthRevision = false;

  return {
    read: () => vaultStorage.read(),
    async clear() {
      await storage.reset();
    },
    async write(vault: PersistedVault) {
      const current = await storage.readState();
      const bump = bumpAuthRevision || current.authRevision === 0;
      const envelope: SyncEnvelope = {
        protocolVersion: SYNC_PROTOCOL_VERSION,
        syncRevision: current.syncRevision + 1,
        authRevision: current.authRevision + (bump ? 1 : 0),
        vault,
      };
      await storage.write(envelope, { local: true });
    },
    async withAuthRevisionBump(action) {
      bumpAuthRevision = true;
      try {
        return await action();
      } finally {
        bumpAuthRevision = false;
      }
    },
  };
}
