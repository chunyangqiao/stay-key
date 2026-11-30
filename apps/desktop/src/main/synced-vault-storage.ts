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
  serialize: <T>(action: () => Promise<T>) => Promise<T>;
};

/** Every write commits the next envelope and notifies subscribers; wrap credential changes in withAuthRevisionBump. */
export function createSyncedVaultStorage(options: SyncedVaultStorageOptions): SyncedVaultStorage {
  const { storage, vaultStorage, serialize } = options;
  let bumpAuthRevision = false;

  return {
    read: () => vaultStorage.read(),
    clear: () => vaultStorage.clear(),
    write(vault: PersistedVault) {
      return serialize(async () => {
        const current = await storage.read();
        const bump = bumpAuthRevision || current === undefined;
        const envelope: SyncEnvelope = {
          protocolVersion: SYNC_PROTOCOL_VERSION,
          syncRevision: (current?.syncRevision ?? 0) + 1,
          authRevision: (current?.authRevision ?? 0) + (bump ? 1 : 0),
          vault,
        };
        await storage.write(envelope, { local: true });
      });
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
