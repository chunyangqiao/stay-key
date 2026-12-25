import {
  COOLDOWN_MS,
  MAX_FAILED_ATTEMPTS,
  cipherBlobSchema,
  createSerialQueue,
  vaultFingerprint,
} from "@stay-key/core";
import { z } from "zod";

import type { PersistedVault } from "@stay-key/core";

const PENDING_COUNTERS_KEY = "stay-key.pending-unlock-counters";
const pendingCountersQueue = createSerialQueue();

const wrappedDekSchema = cipherBlobSchema.strict();

const pendingCounterSchema = z
  .object({
    id: z.string().min(1),
    authRevision: z.number().int().nonnegative(),
    baseSyncRevision: z.number().int().nonnegative(),
    baseMasterContentFingerprint: z.string().length(16),
    baseRecoveryContentFingerprint: z.string().length(16),
    masterWrappedDek: wrappedDekSchema,
    recoveryWrappedDek: wrappedDekSchema,
    baseMasterFailCount: z.number().int().nonnegative(),
    baseRecoveryFailCount: z.number().int().nonnegative(),
    baseMasterCooldownUntil: z.number().int().nonnegative().optional(),
    baseRecoveryCooldownUntil: z.number().int().nonnegative().optional(),
    pinDelta: z.number().int(),
    recoveryDelta: z.number().int(),
    resetPin: z.boolean().optional(),
    resetRecovery: z.boolean().optional(),
    appliedToVault: z.boolean(),
    masterCooldownUntil: z.number().int().nonnegative().optional(),
    recoveryCooldownUntil: z.number().int().nonnegative().optional(),
  })
  .strict();

const pendingCountersSchema = z.array(pendingCounterSchema);

type PendingUnlockCounters = z.infer<typeof pendingCounterSchema>;

function contentFingerprint(vault: PersistedVault, credential: "master" | "recovery"): string {
  return vaultFingerprint({
    ...vault,
    ...(credential === "master"
      ? { masterFailCount: 0, masterCooldownUntil: undefined }
      : { recoveryFailCount: 0, recoveryCooldownUntil: undefined }),
  });
}

async function readPendingUnlockCountersQueued(): Promise<PendingUnlockCounters[]> {
  const stored = (await chrome.storage.local.get(PENDING_COUNTERS_KEY))[PENDING_COUNTERS_KEY];
  if (stored === undefined) {
    return [];
  }
  const parsed = pendingCountersSchema.safeParse(stored);
  if (parsed.success) {
    return parsed.data;
  }
  await chrome.storage.local.remove(PENDING_COUNTERS_KEY);
  return [];
}

export function readPendingUnlockCounters(): Promise<PendingUnlockCounters[]> {
  return pendingCountersQueue(readPendingUnlockCountersQueued);
}

async function mutatePendingUnlockCounters(
  update: (pending: PendingUnlockCounters[]) => PendingUnlockCounters[] | undefined,
): Promise<void> {
  await pendingCountersQueue(async () => {
    const pending = await readPendingUnlockCountersQueued();
    const next = update(pending);
    if (next === undefined) {
      return;
    }
    await chrome.storage.local.set({ [PENDING_COUNTERS_KEY]: next });
  });
}

export async function recordPendingUnlockCounters(
  previous: PersistedVault,
  next: PersistedVault,
  authRevision: number,
  baseSyncRevision: number,
  options: { resetPin?: boolean; resetRecovery?: boolean } = {},
): Promise<string | undefined> {
  const pinDelta = next.masterFailCount - previous.masterFailCount;
  const recoveryDelta = next.recoveryFailCount - previous.recoveryFailCount;
  if (pinDelta === 0 && recoveryDelta === 0 && !options.resetPin && !options.resetRecovery) {
    return undefined;
  }
  return pendingCountersQueue(async () => {
    const existing = await readPendingUnlockCountersQueued();
    const pending: PendingUnlockCounters = {
      id: crypto.randomUUID(),
      authRevision,
      baseSyncRevision,
      baseMasterContentFingerprint: contentFingerprint(previous, "master"),
      baseRecoveryContentFingerprint: contentFingerprint(previous, "recovery"),
      masterWrappedDek: next.wrappedDekByMaster,
      recoveryWrappedDek: next.wrappedDekByRecovery,
      baseMasterFailCount: previous.masterFailCount,
      baseRecoveryFailCount: previous.recoveryFailCount,
      baseMasterCooldownUntil: previous.masterCooldownUntil,
      baseRecoveryCooldownUntil: previous.recoveryCooldownUntil,
      pinDelta,
      recoveryDelta,
      resetPin: options.resetPin,
      resetRecovery: options.resetRecovery,
      appliedToVault: true,
      masterCooldownUntil: next.masterCooldownUntil,
      recoveryCooldownUntil: next.recoveryCooldownUntil,
    };
    await chrome.storage.local.set({ [PENDING_COUNTERS_KEY]: [...existing, pending] });
    return pending.id;
  });
}

export async function clearPendingUnlockCounters(): Promise<void> {
  await pendingCountersQueue(async () => chrome.storage.local.remove(PENDING_COUNTERS_KEY));
}

export async function clearAppliedPendingUnlockCounters(): Promise<void> {
  await mutatePendingUnlockCounters((pending) =>
    pending.filter((operation) => !operation.appliedToVault),
  );
}

export async function markPendingUnlockCountersUnapplied(): Promise<void> {
  await mutatePendingUnlockCounters((pending) =>
    pending.length === 0
      ? undefined
      : pending.map((operation) => ({ ...operation, appliedToVault: false })),
  );
}

export async function removePendingUnlockCounters(id: string): Promise<void> {
  await mutatePendingUnlockCounters((pending) =>
    pending.filter((operation) => operation.id !== id),
  );
}

export async function updatePendingUnlockCounters(
  id: string,
  next: PendingUnlockCounters,
): Promise<void> {
  await mutatePendingUnlockCounters((pending) =>
    pending.map((operation) => (operation.id === id ? next : operation)),
  );
}

type WrappedDek = PersistedVault["wrappedDekByMaster"];

type CounterReconciliation = {
  delta: number;
  reset: boolean | undefined;
  cooldownUntil: number | undefined;
};

type CounterReconciliationInput = {
  delta: number;
  reset: boolean | undefined;
  cooldownUntil: number | undefined;
  wrappedDek: WrappedDek;
  latestWrappedDek: WrappedDek;
  baseFailCount: number;
  latestFailCount: number;
  baseCooldownUntil: number | undefined;
  latestCooldownUntil: number | undefined;
  baseSyncRevision: number;
  syncRevision: number;
  authRevision: number;
  pendingAuthRevision: number;
  sameContent: boolean;
};

const COUNTER_FIELDS = {
  master: {
    delta: "pinDelta",
    reset: "resetPin",
    cooldownUntil: "masterCooldownUntil",
    wrappedDek: "masterWrappedDek",
    latestWrappedDek: "wrappedDekByMaster",
    baseFailCount: "baseMasterFailCount",
    latestFailCount: "masterFailCount",
    baseCooldownUntil: "baseMasterCooldownUntil",
    latestCooldownUntil: "masterCooldownUntil",
  },
  recovery: {
    delta: "recoveryDelta",
    reset: "resetRecovery",
    cooldownUntil: "recoveryCooldownUntil",
    wrappedDek: "recoveryWrappedDek",
    latestWrappedDek: "wrappedDekByRecovery",
    baseFailCount: "baseRecoveryFailCount",
    latestFailCount: "recoveryFailCount",
    baseCooldownUntil: "baseRecoveryCooldownUntil",
    latestCooldownUntil: "recoveryCooldownUntil",
  },
} as const;

function reconcileCounter(input: CounterReconciliationInput): CounterReconciliation {
  const cleared: CounterReconciliation = { delta: 0, reset: false, cooldownUntil: undefined };
  if (
    input.wrappedDek.iv !== input.latestWrappedDek.iv ||
    input.wrappedDek.ciphertext !== input.latestWrappedDek.ciphertext
  ) {
    return cleared;
  }
  if (input.syncRevision <= input.baseSyncRevision) {
    return {
      delta: input.delta,
      reset: input.reset,
      cooldownUntil: input.cooldownUntil,
    };
  }
  if (
    input.latestFailCount < input.baseFailCount ||
    (input.delta > 0 &&
      input.authRevision === input.pendingAuthRevision &&
      input.latestFailCount === input.baseFailCount &&
      input.sameContent)
  ) {
    return cleared;
  }
  if (
    (input.reset || input.delta < 0) &&
    (input.latestFailCount > input.baseFailCount ||
      (input.latestCooldownUntil ?? 0) > (input.baseCooldownUntil ?? 0))
  ) {
    return cleared;
  }
  return {
    delta: input.delta,
    reset: input.reset,
    cooldownUntil: input.cooldownUntil,
  };
}

export function reconcilePendingUnlockCounters(
  pending: PendingUnlockCounters,
  latest: PersistedVault,
  syncRevision: number,
  authRevision: number,
): PendingUnlockCounters | undefined {
  const next = { ...pending, authRevision };
  for (const credential of ["master", "recovery"] as const) {
    const fields = COUNTER_FIELDS[credential];
    const sameContent =
      contentFingerprint(latest, credential) ===
      (credential === "master"
        ? pending.baseMasterContentFingerprint
        : pending.baseRecoveryContentFingerprint);
    const reconciled = reconcileCounter({
      delta: pending[fields.delta],
      reset: pending[fields.reset],
      cooldownUntil: pending[fields.cooldownUntil],
      wrappedDek: pending[fields.wrappedDek],
      latestWrappedDek: latest[fields.latestWrappedDek],
      baseFailCount: pending[fields.baseFailCount],
      latestFailCount: latest[fields.latestFailCount],
      baseCooldownUntil: pending[fields.baseCooldownUntil],
      latestCooldownUntil: latest[fields.latestCooldownUntil],
      baseSyncRevision: pending.baseSyncRevision,
      syncRevision,
      authRevision,
      pendingAuthRevision: pending.authRevision,
      sameContent,
    });
    next[fields.delta] = reconciled.delta;
    next[fields.reset] = reconciled.reset;
    next[fields.cooldownUntil] = reconciled.cooldownUntil;
  }
  if (
    next.pinDelta === 0 &&
    next.recoveryDelta === 0 &&
    next.resetPin !== true &&
    next.resetRecovery !== true
  ) {
    return undefined;
  }
  return next;
}

export async function rebasePendingUnlockCounters(
  latest: PersistedVault,
  syncRevision: number,
  authRevision: number,
): Promise<void> {
  await mutatePendingUnlockCounters((pending) =>
    pending.length === 0
      ? undefined
      : pending.map((operation) => ({
          ...operation,
          authRevision,
          baseSyncRevision: syncRevision,
          baseMasterContentFingerprint: contentFingerprint(latest, "master"),
          baseRecoveryContentFingerprint: contentFingerprint(latest, "recovery"),
          baseMasterFailCount: latest.masterFailCount,
          baseRecoveryFailCount: latest.recoveryFailCount,
          baseMasterCooldownUntil: latest.masterCooldownUntil,
          baseRecoveryCooldownUntil: latest.recoveryCooldownUntil,
        })),
  );
}

function mergeCounter(
  latestFailCount: number,
  latestCooldownUntil: number | undefined,
  attemptedCooldownUntil: number | undefined,
  delta: number,
  reset: boolean,
): { failCount: number; cooldownUntil: number | undefined } {
  const failCount = reset || delta < 0 ? 0 : delta > 0 ? latestFailCount + delta : latestFailCount;
  const cooldownUntil =
    !reset && delta > 0 && failCount >= MAX_FAILED_ATTEMPTS
      ? Math.max(latestCooldownUntil ?? 0, attemptedCooldownUntil ?? Date.now() + COOLDOWN_MS)
      : reset || delta < 0
        ? undefined
        : latestCooldownUntil;
  return { failCount, cooldownUntil };
}

export function mergeUnlockCounters(
  latest: PersistedVault,
  attempted: PersistedVault,
  pinDelta: number,
  recoveryDelta: number,
  resetPin = false,
  resetRecovery = false,
): PersistedVault {
  const master = mergeCounter(
    latest.masterFailCount,
    latest.masterCooldownUntil,
    attempted.masterCooldownUntil,
    pinDelta,
    resetPin,
  );
  const recovery = mergeCounter(
    latest.recoveryFailCount,
    latest.recoveryCooldownUntil,
    attempted.recoveryCooldownUntil,
    recoveryDelta,
    resetRecovery,
  );
  return {
    ...latest,
    masterFailCount: master.failCount,
    masterCooldownUntil: master.cooldownUntil,
    recoveryFailCount: recovery.failCount,
    recoveryCooldownUntil: recovery.cooldownUntil,
  };
}

export function mergePendingUnlockCounters(
  latest: PersistedVault,
  pending: PendingUnlockCounters,
): PersistedVault {
  return mergeUnlockCounters(
    latest,
    {
      ...latest,
      masterCooldownUntil: pending.masterCooldownUntil,
      recoveryCooldownUntil: pending.recoveryCooldownUntil,
    },
    pending.pinDelta,
    pending.recoveryDelta,
    pending.resetPin,
    pending.resetRecovery,
  );
}
