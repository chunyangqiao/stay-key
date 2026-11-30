import { readFile } from "node:fs/promises";

import {
  SYNC_PROTOCOL_VERSION,
  authRevisionSchema,
  syncEnvelopeSchema,
  syncRevisionSchema,
} from "@stay-key/protocol";
import { z } from "zod";

import { writeFileAtomic } from "./atomic-file";
import { createSerialQueue } from "./serial-queue";

import type { VaultStorage } from "@stay-key/core";
import type { SyncEnvelope } from "@stay-key/protocol";

const CORRUPT_SYNC_STATE = "同步状态文件已损坏，无法读取。";

const syncStateSchema = z
  .object({ syncRevision: syncRevisionSchema, authRevision: authRevisionSchema })
  .strict();

type SyncState = z.infer<typeof syncStateSchema>;

export type EnvelopeWriteOptions = { local?: boolean };

export type EnvelopeStorage = {
  read: () => Promise<SyncEnvelope | undefined>;
  write: (envelope: SyncEnvelope, options?: EnvelopeWriteOptions) => Promise<void>;
  subscribe: (
    listener: (envelope: SyncEnvelope, options: EnvelopeWriteOptions) => void,
  ) => () => void;
};

export function createFileEnvelopeStorage(
  vaultStorage: VaultStorage,
  statePath: string,
): EnvelopeStorage {
  const serialize = createSerialQueue();
  const listeners = new Set<(envelope: SyncEnvelope, options: EnvelopeWriteOptions) => void>();

  async function readState(): Promise<SyncState> {
    let contents: string;
    try {
      contents = await readFile(statePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { syncRevision: 0, authRevision: 0 };
      }
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(contents);
    } catch {
      throw new Error(CORRUPT_SYNC_STATE);
    }
    const state = syncStateSchema.safeParse(parsed);
    if (!state.success) {
      throw new Error(CORRUPT_SYNC_STATE);
    }
    return state.data;
  }

  function writeState(state: SyncState): Promise<void> {
    return writeFileAtomic(statePath, JSON.stringify(state));
  }

  return {
    async read() {
      const vault = await vaultStorage.read();
      if (vault === undefined) {
        return undefined;
      }
      const state = await readState();
      return syncEnvelopeSchema.parse({
        protocolVersion: SYNC_PROTOCOL_VERSION,
        syncRevision: state.syncRevision,
        authRevision: state.authRevision,
        vault,
      });
    },
    write(envelope, options) {
      return serialize(async () => {
        await writeState({
          syncRevision: envelope.syncRevision,
          authRevision: envelope.authRevision,
        });
        await vaultStorage.write(envelope.vault);
        const writeOptions = options ?? {};
        for (const listener of listeners) {
          listener(envelope, writeOptions);
        }
      });
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
