import { randomUUID } from "node:crypto";
import { readdir, rm } from "node:fs/promises";
import path from "node:path";

import { validateVaultIntegrity } from "@stay-key/core";
import { SYNC_PROTOCOL_VERSION } from "@stay-key/protocol";

import type { EnvelopeStorage } from "./envelope-storage";
import type { PersistedVault } from "@stay-key/core";
import type {
  MigrationDecisionInvalidError,
  MigrationNotFoundError,
  MigrationSource,
  MigrationStageError,
  NotPairedError,
  SyncEnvelope,
  SyncMigrationStatus,
} from "@stay-key/protocol";
import type { MigrationDecision } from "@stay-key/ui/client";

const MAX_REMEMBERED_RESULTS = 8;
const MIGRATION_ARCHIVE_PREFIX = "vault.before-migration-";

export async function clearMigrationArchives(userDataDir: string): Promise<void> {
  const entries = await readdir(userDataDir);
  await Promise.all(
    entries
      .filter(
        (name) =>
          name.startsWith(MIGRATION_ARCHIVE_PREFIX) &&
          (name.endsWith(".json") || name.endsWith(".json.tmp")),
      )
      .map((name) => rm(path.join(userDataDir, name), { force: true })),
  );
}

type MigrationSnapshot = {
  migrationId: string;
  clientName: string;
  receivedAt: number;
};

type MigrationStageResult =
  | { ok: true; migrationId: string }
  | { ok: false; error: MigrationStageError | NotPairedError };

type MigrationResolveResult =
  | { ok: true; status: SyncMigrationStatus }
  | {
      ok: false;
      error: MigrationNotFoundError | MigrationDecisionInvalidError | NotPairedError;
    };

type MigrationEvent =
  | { type: "pending"; snapshot: MigrationSnapshot }
  | { type: "committed"; envelope: SyncEnvelope; source: MigrationSource }
  | { type: "cancelled" };

export type MigrationManager = {
  stage(
    input: { clientId: string; clientName: string; vault: PersistedVault },
    isAuthorized: () => boolean,
  ): Promise<MigrationStageResult>;
  cancelForClient(clientId: string): boolean;
  cancelPending(): boolean;
  resolve(
    decision: MigrationDecision,
    isAuthorized: () => boolean,
  ): Promise<MigrationResolveResult>;
  status(migrationId: string): SyncMigrationStatus | undefined;
  snapshot(): MigrationSnapshot | undefined;
  subscribe(listener: (event: MigrationEvent) => void): () => void;
};

type MigrationManagerOptions = {
  storage: EnvelopeStorage;
  serialize: <T>(action: () => Promise<T>) => Promise<T>;
  retainVault: (vault: PersistedVault, migrationId: string) => Promise<void>;
  discardRetainedVault?: (migrationId: string) => Promise<void>;
  createId?: () => string;
  now?: () => number;
};

type PendingMigration = MigrationSnapshot & {
  clientId: string;
  vault: PersistedVault;
};

export function createMigrationManager(options: MigrationManagerOptions): MigrationManager {
  const { storage, serialize, retainVault, discardRetainedVault } = options;
  const createId = options.createId ?? randomUUID;
  const now = options.now ?? Date.now;
  const listeners = new Set<(event: MigrationEvent) => void>();
  const results = new Map<string, SyncMigrationStatus>();
  let pending: PendingMigration | undefined;
  let generation = 0;

  function notify(event: MigrationEvent): void {
    for (const listener of listeners) {
      listener(event);
    }
  }

  function remember(migrationId: string, status: SyncMigrationStatus): void {
    results.set(migrationId, status);
    if (results.size > MAX_REMEMBERED_RESULTS) {
      const oldest = results.keys().next().value;
      if (oldest !== undefined) {
        results.delete(oldest);
      }
    }
  }

  function snapshot(): MigrationSnapshot | undefined {
    if (pending === undefined) {
      return undefined;
    }
    return {
      migrationId: pending.migrationId,
      clientName: pending.clientName,
      receivedAt: pending.receivedAt,
    };
  }

  function cancelStaged(staged: PendingMigration): boolean {
    pending = undefined;
    const status: SyncMigrationStatus = { status: "cancelled" };
    remember(staged.migrationId, status);
    notify({ type: "cancelled" });
    return true;
  }

  function cancelForClient(clientId: string): boolean {
    return pending?.clientId === clientId ? cancelStaged(pending) : false;
  }

  function cancelPending(): boolean {
    generation += 1;
    return pending === undefined ? false : cancelStaged(pending);
  }

  return {
    stage(input, isAuthorized) {
      const requestGeneration = generation;
      return serialize(async () => {
        if (requestGeneration !== generation) {
          return { ok: false, error: { code: "migration-busy" } };
        }
        if (!isAuthorized()) {
          return { ok: false, error: { code: "not-paired" } };
        }
        if (pending !== undefined && pending.clientId !== input.clientId) {
          return { ok: false, error: { code: "migration-busy" } };
        }

        const issues = validateVaultIntegrity(input.vault);
        if (issues.length > 0) {
          return { ok: false, error: { code: "vault-integrity-invalid", issues } };
        }

        const migrationId = createId();
        const receivedAt = now();
        pending = {
          migrationId,
          clientId: input.clientId,
          clientName: input.clientName,
          receivedAt,
          vault: input.vault,
        };
        notify({
          type: "pending",
          snapshot: { migrationId, clientName: input.clientName, receivedAt },
        });
        return { ok: true, migrationId };
      });
    },

    resolve(decision, isAuthorized) {
      return serialize(async (): Promise<MigrationResolveResult> => {
        if (!isAuthorized()) {
          return { ok: false, error: { code: "not-paired" } };
        }
        if (pending === undefined) {
          return { ok: false, error: { code: "migration-not-found" } };
        }

        const staged = pending;
        if (decision === "cancel") {
          cancelStaged(staged);
          const status: SyncMigrationStatus = { status: "cancelled" };
          return { ok: true, status };
        }

        const state = await storage.readState();
        const current = state.reset ? undefined : await storage.read();
        if (!isAuthorized()) {
          return { ok: false, error: { code: "not-paired" } };
        }
        if (decision === "keep-desktop") {
          if (current === undefined) {
            return { ok: false, error: { code: "migration-decision-invalid" } };
          }
          pending = undefined;
          const status: SyncMigrationStatus = {
            status: "committed",
            source: "desktop",
            syncRevision: current.syncRevision,
            authRevision: current.authRevision,
          };
          remember(staged.migrationId, status);
          notify({ type: "committed", envelope: current, source: "desktop" });
          return { ok: true, status };
        }

        if (current !== undefined) {
          await retainVault(current.vault, staged.migrationId);
        }
        if (!isAuthorized()) {
          await discardRetainedVault?.(staged.migrationId);
          return { ok: false, error: { code: "not-paired" } };
        }
        const envelope: SyncEnvelope = {
          protocolVersion: SYNC_PROTOCOL_VERSION,
          syncRevision: state.syncRevision + 1,
          authRevision: state.authRevision + 1,
          vault: staged.vault,
        };
        await storage.write(envelope);
        pending = undefined;
        const status: SyncMigrationStatus = {
          status: "committed",
          source: "extension",
          syncRevision: envelope.syncRevision,
          authRevision: envelope.authRevision,
        };
        remember(staged.migrationId, status);
        notify({ type: "committed", envelope, source: "extension" });
        return { ok: true, status };
      });
    },

    cancelForClient,
    cancelPending,

    status(migrationId) {
      if (pending?.migrationId === migrationId) {
        return { status: "pending" };
      }
      return results.get(migrationId);
    },

    snapshot,

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
