import { vaultFingerprint } from "@stay-key/core";

import {
  mergeUnlockCounters,
  readPendingUnlockCounters,
  recordPendingUnlockCounters,
  removePendingUnlockCounters,
} from "./unlock-counters";

import type { DesktopConnection } from "./desktop-connection";
import type { DesktopMigrationRecord } from "./desktop-migration";
import type { PersistedVault } from "@stay-key/core";
import type { SyncStatus } from "@stay-key/ui/client";

type UnlockCounterSyncPorts = {
  getConnection(): DesktopConnection;
  getSyncStatus(): SyncStatus;
  writeMode(): Promise<"local" | "sync">;
  readMigrationRecord(): Promise<DesktopMigrationRecord | undefined>;
  readVault(): Promise<PersistedVault | undefined>;
  authUpdatePending(): Promise<boolean>;
};

export function createUnlockCounterSync(ports: UnlockCounterSyncPorts) {
  async function recordPendingCountersIfMigrated(
    previous: PersistedVault,
    next: PersistedVault,
    resetPin: boolean,
    resetRecovery: boolean,
  ): Promise<string | undefined> {
    if (
      (await ports.readMigrationRecord())?.status !== "completed" ||
      ports.getSyncStatus() === "local-only"
    ) {
      return undefined;
    }
    const connection = ports.getConnection();
    return recordPendingUnlockCounters(
      previous,
      next,
      connection.getState().authRevision ?? 0,
      connection.getAppliedSyncRevision(),
      { resetPin, resetRecovery },
    );
  }

  return async function syncUnlockCounters(
    previous: PersistedVault | undefined,
    next: PersistedVault | undefined,
    resetPin = false,
    resetRecovery = false,
  ): Promise<boolean> {
    if (
      previous === undefined ||
      next === undefined ||
      (vaultFingerprint(previous) === vaultFingerprint(next) && !resetPin && !resetRecovery)
    ) {
      return true;
    }
    const pinDelta = next.masterFailCount - previous.masterFailCount;
    const recoveryDelta = next.recoveryFailCount - previous.recoveryFailCount;
    if (pinDelta === 0 && recoveryDelta === 0 && !resetPin && !resetRecovery) {
      return true;
    }
    let mode: "local" | "sync";
    try {
      mode = await ports.writeMode();
    } catch {
      await recordPendingCountersIfMigrated(previous, next, resetPin, resetRecovery);
      return true;
    }
    if (mode !== "sync") {
      return true;
    }
    const connection = ports.getConnection();
    const latest = await ports.readVault();
    if (latest === undefined || (await ports.authUpdatePending())) {
      return false;
    }
    if (vaultFingerprint(latest) !== vaultFingerprint(next)) {
      const operationId = await recordPendingCountersIfMigrated(
        previous,
        next,
        resetPin,
        resetRecovery,
      );
      if (operationId === undefined) {
        return false;
      }
      void connection.ensureConnected().catch((error: unknown) => {
        console.error("Could not reconcile queued unlock counters.", error);
      });
      return true;
    }
    let candidate = next;
    if ((await readPendingUnlockCounters()).length > 0) {
      const operationId = await recordPendingCountersIfMigrated(
        previous,
        next,
        resetPin,
        resetRecovery,
      );
      if (operationId === undefined) {
        return false;
      }
      void connection.ensureConnected().catch((error: unknown) => {
        console.error("Could not reconcile queued unlock counters.", error);
      });
      return true;
    }
    if (pinDelta === 0 && recoveryDelta === 0) {
      const operationId = await recordPendingCountersIfMigrated(
        previous,
        next,
        resetPin,
        resetRecovery,
      );
      if (operationId === undefined) {
        return false;
      }
      const result = await connection.submit(candidate, {
        baseSyncRevision: connection.getAppliedSyncRevision(),
        operationId,
      });
      return result.ok || result.reason === "conflict" || result.reason === "unavailable";
    }
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const operationId = await recordPendingCountersIfMigrated(
        previous,
        next,
        resetPin,
        resetRecovery,
      );
      if (operationId === undefined) {
        return false;
      }
      const result = await connection.submit(candidate, {
        baseSyncRevision: connection.getAppliedSyncRevision(),
        operationId,
      });
      if (result.ok || result.reason === "unavailable") {
        return true;
      }
      if (result.reason !== "conflict") {
        console.error("Could not synchronize unlock attempt counters.", result);
        return false;
      }
      if (attempt === 2) {
        return false;
      }
      if (!(await readPendingUnlockCounters()).some((pending) => pending.id === operationId)) {
        return true;
      }
      await removePendingUnlockCounters(operationId);
      const latest = await ports.readVault();
      if (latest === undefined || (await ports.authUpdatePending())) {
        return false;
      }
      candidate = mergeUnlockCounters(
        latest,
        next,
        pinDelta,
        recoveryDelta,
        resetPin,
        resetRecovery,
      );
    }
    return false;
  };
}
