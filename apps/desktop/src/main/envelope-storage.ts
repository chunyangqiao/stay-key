import { readFile, rm } from "node:fs/promises";

import { createSerialQueue } from "@stay-key/core";
import {
  SYNC_PROTOCOL_VERSION,
  authRevisionSchema,
  syncEnvelopeSchema,
  syncRevisionSchema,
} from "@stay-key/protocol";
import { z } from "zod";

import { writeFileAtomic } from "./atomic-file";

import type { VaultStorage } from "@stay-key/core";
import type { SyncEnvelope } from "@stay-key/protocol";

const CORRUPT_SYNC_STATE = "同步状态文件已损坏，无法读取。";
const MISSING_SYNC_STATE = "同步状态文件缺失，无法读取已有保险库。";

const syncStateSchema = z
  .object({
    syncRevision: syncRevisionSchema,
    authRevision: authRevisionSchema,
    reset: z.boolean().optional(),
    lastResetRevision: syncRevisionSchema.optional(),
    lastResetAuthRevision: authRevisionSchema.optional(),
    counterOperationIds: z.array(z.string().min(1)).optional(),
  })
  .strict();

const transactionSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("write"),
      envelope: syncEnvelopeSchema,
      lastResetRevision: syncRevisionSchema.optional(),
      lastResetAuthRevision: authRevisionSchema.optional(),
      counterOperationIds: z.array(z.string().min(1)).optional(),
    })
    .strict(),
  z.object({ type: z.literal("reset"), state: syncStateSchema }).strict(),
]);

type EnvelopeTransaction = z.infer<typeof transactionSchema>;

export type EnvelopeState = {
  syncRevision: number;
  authRevision: number;
  reset: boolean;
  lastResetRevision?: number;
  lastResetAuthRevision?: number;
  counterOperationIds?: string[];
};

type EnvelopeWriteOptions = { local?: boolean; counterOperationId?: string };

export type EnvelopeStorage = {
  read: () => Promise<SyncEnvelope | undefined>;
  readState: () => Promise<EnvelopeState>;
  write: (envelope: SyncEnvelope, options?: EnvelopeWriteOptions) => Promise<void>;
  recordCounterOperation: (operationId: string) => Promise<void>;
  reset: () => Promise<EnvelopeState>;
  subscribe: (
    listener: (envelope: SyncEnvelope, options: EnvelopeWriteOptions) => void,
  ) => () => void;
  subscribeReset: (listener: (state: EnvelopeState) => void) => () => void;
};

export function createFileEnvelopeStorage(
  vaultStorage: VaultStorage,
  statePath: string,
): EnvelopeStorage {
  const transactionPath = `${statePath}.transaction`;
  const serialize = createSerialQueue();
  const listeners = new Set<(envelope: SyncEnvelope, options: EnvelopeWriteOptions) => void>();
  const resetListeners = new Set<(state: EnvelopeState) => void>();

  async function readStateFile(): Promise<EnvelopeState> {
    let contents: string;
    try {
      contents = await readFile(statePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        if ((await vaultStorage.read()) !== undefined) {
          throw new Error(MISSING_SYNC_STATE);
        }
        return { syncRevision: 0, authRevision: 0, reset: false };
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
    return { ...state.data, reset: state.data.reset ?? false };
  }

  async function recover(): Promise<void> {
    let contents: string;
    try {
      contents = await readFile(transactionPath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return;
      }
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(contents);
    } catch {
      throw new Error(CORRUPT_SYNC_STATE);
    }
    const transaction = transactionSchema.safeParse(parsed);
    if (!transaction.success) {
      throw new Error(CORRUPT_SYNC_STATE);
    }
    if (transaction.data.type === "write") {
      const { envelope } = transaction.data;
      await vaultStorage.write(envelope.vault);
      await writeState({
        syncRevision: envelope.syncRevision,
        authRevision: envelope.authRevision,
        ...persistedMetadata(transaction.data),
      });
    } else {
      await vaultStorage.clear();
      await writeState(transaction.data.state);
    }
    await rm(transactionPath, { force: true });
  }

  function writeState(state: Omit<EnvelopeState, "reset"> & { reset?: boolean }): Promise<void> {
    return writeFileAtomic(statePath, JSON.stringify(state));
  }

  function appendCounterOperationId(
    current: string[] | undefined,
    operationId: string | undefined,
  ): string[] {
    const next = [...(current ?? [])];
    if (operationId !== undefined && !next.includes(operationId)) {
      next.push(operationId);
    }
    return next;
  }

  function persistedMetadata(current: {
    lastResetRevision?: number;
    lastResetAuthRevision?: number;
    counterOperationIds?: string[];
  }) {
    return {
      ...(current.lastResetRevision === undefined
        ? {}
        : { lastResetRevision: current.lastResetRevision }),
      ...(current.lastResetAuthRevision === undefined
        ? {}
        : { lastResetAuthRevision: current.lastResetAuthRevision }),
      ...(current.counterOperationIds === undefined || current.counterOperationIds.length === 0
        ? {}
        : { counterOperationIds: current.counterOperationIds }),
    };
  }

  return {
    async read() {
      return serialize(async () => {
        await recover();
        const state = await readStateFile();
        if (state.reset) {
          return undefined;
        }
        const vault = await vaultStorage.read();
        if (vault === undefined) {
          return undefined;
        }
        return syncEnvelopeSchema.parse({
          protocolVersion: SYNC_PROTOCOL_VERSION,
          syncRevision: state.syncRevision,
          authRevision: state.authRevision,
          vault,
        });
      });
    },
    readState() {
      return serialize(async () => {
        await recover();
        return readStateFile();
      });
    },
    write(envelope, options) {
      return serialize(async () => {
        await recover();
        const current = await readStateFile();
        const counterOperationIds = appendCounterOperationId(
          current.counterOperationIds,
          options?.counterOperationId,
        );
        await writeFileAtomic(
          transactionPath,
          JSON.stringify({
            type: "write",
            envelope,
            ...persistedMetadata({ ...current, counterOperationIds }),
          } satisfies EnvelopeTransaction),
        );
        await vaultStorage.write(envelope.vault);
        await writeState({
          syncRevision: envelope.syncRevision,
          authRevision: envelope.authRevision,
          ...persistedMetadata({ ...current, counterOperationIds }),
        });
        await rm(transactionPath, { force: true });
        const writeOptions = options ?? {};
        for (const listener of listeners) {
          listener(envelope, writeOptions);
        }
      });
    },
    recordCounterOperation(operationId) {
      return serialize(async () => {
        await recover();
        const current = await readStateFile();
        const counterOperationIds = appendCounterOperationId(
          current.counterOperationIds,
          operationId,
        );
        if (counterOperationIds.length !== (current.counterOperationIds?.length ?? 0)) {
          await writeState({
            syncRevision: current.syncRevision,
            authRevision: current.authRevision,
            ...persistedMetadata({ ...current, counterOperationIds }),
            ...(current.reset ? { reset: true } : {}),
          });
        }
      });
    },
    reset() {
      return serialize(async () => {
        await recover();
        const current = await readStateFile();
        const state: EnvelopeState = {
          syncRevision: current.syncRevision + 1,
          authRevision: current.authRevision + 1,
          reset: true,
          lastResetRevision: current.syncRevision + 1,
          lastResetAuthRevision: current.authRevision + 1,
          ...(current.counterOperationIds === undefined
            ? {}
            : { counterOperationIds: current.counterOperationIds }),
        };
        await writeFileAtomic(
          transactionPath,
          JSON.stringify({ type: "reset", state } satisfies EnvelopeTransaction),
        );
        await vaultStorage.clear();
        await writeState(state);
        await rm(transactionPath, { force: true });
        for (const listener of resetListeners) {
          listener(state);
        }
        return state;
      });
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    subscribeReset(listener) {
      resetListeners.add(listener);
      return () => {
        resetListeners.delete(listener);
      };
    },
  };
}
