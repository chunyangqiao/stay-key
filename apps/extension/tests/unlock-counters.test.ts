import { afterEach, expect, it, vi } from "vitest";

import {
  clearAppliedPendingUnlockCounters,
  markPendingUnlockCountersUnapplied,
  mergePendingUnlockCounters,
  readPendingUnlockCounters,
  rebasePendingUnlockCounters,
  recordPendingUnlockCounters,
  reconcilePendingUnlockCounters,
  removePendingUnlockCounters,
  updatePendingUnlockCounters,
} from "../src/shared/sync/unlock-counters";
import { installRuntime } from "./chrome-runtime";
import { encryptedEnvelope, stopTestServices } from "./desktop-service-harness";

afterEach(async () => {
  vi.unstubAllGlobals();
  await stopTestServices();
});

it("keeps each unsynced counter delta under a distinct idempotency id", async () => {
  installRuntime();
  const { vault } = await encryptedEnvelope("123456");
  const first = { ...vault, masterFailCount: 1 };
  const second = { ...first, masterFailCount: 2 };

  await recordPendingUnlockCounters(vault, first, 1, 1);
  await recordPendingUnlockCounters(first, second, 1, 1);

  const pending = await readPendingUnlockCounters();
  expect(pending).toHaveLength(2);
  expect(pending[0]?.id).not.toBe(pending[1]?.id);
  expect(pending.map((operation) => operation.pinDelta)).toEqual([1, 1]);
});

it("keeps deltas that are no longer present in the working vault", async () => {
  installRuntime();
  const { vault } = await encryptedEnvelope("123456");
  const first = { ...vault, masterFailCount: 1 };
  const second = { ...first, masterFailCount: 2 };
  await recordPendingUnlockCounters(vault, first, 1, 1);
  await recordPendingUnlockCounters(first, second, 1, 1);

  await markPendingUnlockCountersUnapplied();
  await clearAppliedPendingUnlockCounters();

  expect(await readPendingUnlockCounters()).toHaveLength(2);
});

it("queues a zero-delta reset after a successful unlock", async () => {
  installRuntime();
  const { vault } = await encryptedEnvelope("123456");
  await recordPendingUnlockCounters(vault, vault, 1, 1, { resetPin: true });

  const [pending] = await readPendingUnlockCounters();
  expect(pending).toMatchObject({ pinDelta: 0, resetPin: true });
  expect(
    mergePendingUnlockCounters({ ...vault, masterFailCount: 3 }, pending)?.masterFailCount,
  ).toBe(0);
});

it("keeps recovery failures when a PIN change advances the auth revision", async () => {
  installRuntime();
  const { vault } = await encryptedEnvelope("123456");
  const attempted = { ...vault, recoveryFailCount: 1 };
  await recordPendingUnlockCounters(vault, attempted, 1, 1);
  const [pending] = await readPendingUnlockCounters();
  const latest = {
    ...vault,
    wrappedDekByMaster: { ...vault.wrappedDekByMaster, iv: "new-master-iv" },
  };

  expect(reconcilePendingUnlockCounters(pending, latest, 2, 2)).toMatchObject({
    authRevision: 2,
    pinDelta: 0,
    recoveryDelta: 1,
  });
});

it("keeps PIN failures when a recovery change advances the auth revision", async () => {
  installRuntime();
  const { vault } = await encryptedEnvelope("123456");
  const attempted = { ...vault, masterFailCount: 1 };
  await recordPendingUnlockCounters(vault, attempted, 1, 1);
  const [pending] = await readPendingUnlockCounters();
  const latest = {
    ...vault,
    wrappedDekByRecovery: { ...vault.wrappedDekByRecovery, iv: "new-recovery-iv" },
  };

  expect(reconcilePendingUnlockCounters(pending, latest, 2, 2)).toMatchObject({
    authRevision: 2,
    pinDelta: 1,
    recoveryDelta: 0,
  });
});

it("drops a pending PIN failure when the PIN itself changed", async () => {
  installRuntime();
  const { vault } = await encryptedEnvelope("123456");
  const attempted = { ...vault, masterFailCount: 1 };
  await recordPendingUnlockCounters(vault, attempted, 1, 1);
  const [pending] = await readPendingUnlockCounters();
  const latest = {
    ...vault,
    wrappedDekByMaster: { ...vault.wrappedDekByMaster, iv: "new-master-iv" },
  };

  expect(reconcilePendingUnlockCounters(pending, latest, 2, 2)).toBeUndefined();
});

it("compares wrapped DEKs even when the authentication revision is unchanged", async () => {
  installRuntime();
  const { vault } = await encryptedEnvelope("123456");
  await recordPendingUnlockCounters(vault, { ...vault, recoveryFailCount: 1 }, 1, 1);
  const [pending] = await readPendingUnlockCounters();

  expect(
    reconcilePendingUnlockCounters(
      pending,
      {
        ...vault,
        wrappedDekByRecovery: { ...vault.wrappedDekByRecovery, iv: "new-recovery-iv" },
      },
      1,
      1,
    ),
  ).toBeUndefined();
});

it("drops an offline reset when a newer Desktop snapshot added failures", async () => {
  installRuntime();
  const { vault } = await encryptedEnvelope("123456");
  const previous = { ...vault, masterFailCount: 2 };
  await recordPendingUnlockCounters(previous, vault, 1, 1, { resetPin: true });
  const [pending] = await readPendingUnlockCounters();

  expect(
    reconcilePendingUnlockCounters(pending, { ...vault, masterFailCount: 3 }, 2, 1),
  ).toBeUndefined();
});

it("drops an offline failure after a newer Desktop success resets the counter", async () => {
  installRuntime();
  const { vault } = await encryptedEnvelope("123456");
  const attempted = { ...vault, masterFailCount: 1 };
  await recordPendingUnlockCounters(vault, attempted, 1, 1);
  const [pending] = await readPendingUnlockCounters();

  expect(reconcilePendingUnlockCounters(pending, vault, 2, 1)).toBeUndefined();
});

it("keeps an offline failure when a newer Desktop snapshot changed unrelated content", async () => {
  installRuntime();
  const { vault } = await encryptedEnvelope("123456");
  const attempted = { ...vault, masterFailCount: 1 };
  await recordPendingUnlockCounters(vault, attempted, 1, 1);
  const [pending] = await readPendingUnlockCounters();

  expect(
    reconcilePendingUnlockCounters(
      pending,
      {
        ...vault,
        payload: { ...vault.payload, ciphertext: `${vault.payload.ciphertext}remote` },
      },
      2,
      1,
    ),
  ).toMatchObject({ pinDelta: 1 });
});

it("keeps an offline failure when a newer Desktop snapshot also added failures", async () => {
  installRuntime();
  const { vault } = await encryptedEnvelope("123456");
  const attempted = { ...vault, masterFailCount: 1 };
  await recordPendingUnlockCounters(vault, attempted, 1, 1);
  const [pending] = await readPendingUnlockCounters();

  expect(
    reconcilePendingUnlockCounters(pending, { ...vault, masterFailCount: 2 }, 2, 1),
  ).toMatchObject({ pinDelta: 1 });
});

it("keeps a PIN failure when only the newer recovery counter changed", async () => {
  installRuntime();
  const { vault } = await encryptedEnvelope("123456");
  await recordPendingUnlockCounters(vault, { ...vault, masterFailCount: 1 }, 1, 1);
  const [pending] = await readPendingUnlockCounters();

  expect(
    reconcilePendingUnlockCounters(pending, { ...vault, recoveryFailCount: 1 }, 2, 1),
  ).toMatchObject({ pinDelta: 1 });
});

it("keeps a recovery failure when only the newer PIN counter changed", async () => {
  installRuntime();
  const { vault } = await encryptedEnvelope("123456");
  await recordPendingUnlockCounters(vault, { ...vault, recoveryFailCount: 1 }, 1, 1);
  const [pending] = await readPendingUnlockCounters();

  expect(
    reconcilePendingUnlockCounters(pending, { ...vault, masterFailCount: 1 }, 2, 1),
  ).toMatchObject({ recoveryDelta: 1 });
});

it("rebases remaining FIFO operations onto the acknowledged envelope", async () => {
  installRuntime();
  const { vault } = await encryptedEnvelope("123456");
  const first = { ...vault, masterFailCount: 1 };
  const second = { ...first, masterFailCount: 2 };
  await recordPendingUnlockCounters(vault, first, 1, 1);
  await recordPendingUnlockCounters(first, second, 1, 1);

  await rebasePendingUnlockCounters(first, 2, 1);

  const pending = await readPendingUnlockCounters();
  expect(pending[1]).toMatchObject({
    baseSyncRevision: 2,
    baseMasterFailCount: 1,
    pinDelta: 1,
  });
});

it("serializes concurrent pending counter mutations", async () => {
  installRuntime();
  const { vault } = await encryptedEnvelope("123456");
  const firstVault = { ...vault, masterFailCount: 1 };
  const secondVault = { ...vault, masterFailCount: 2 };
  const originalSet = chrome.storage.local.set;
  let releaseFirstSet = () => {};
  let markFirstSetStarted = () => {};
  const firstSetStarted = new Promise<void>((resolve) => {
    markFirstSetStarted = resolve;
  });
  const firstSetBlocked = new Promise<void>((resolve) => {
    releaseFirstSet = resolve;
  });
  let setCalls = 0;
  const set = vi.spyOn(chrome.storage.local, "set").mockImplementation(async (items) => {
    setCalls += 1;
    if (setCalls === 1) {
      markFirstSetStarted();
      await firstSetBlocked;
    }
    await originalSet(items);
  });
  try {
    const first = recordPendingUnlockCounters(vault, firstVault, 1, 1);
    await firstSetStarted;
    const second = recordPendingUnlockCounters(firstVault, secondVault, 1, 1);
    await Promise.resolve();
    releaseFirstSet();

    const ids = await Promise.all([first, second]);
    const pending = await readPendingUnlockCounters();
    expect(pending.map((operation) => operation.id)).toEqual(ids);
  } finally {
    releaseFirstSet();
    set.mockRestore();
  }
});

it("removes and updates only the targeted pending counters", async () => {
  installRuntime();
  const { vault } = await encryptedEnvelope("123456");
  const firstId = await recordPendingUnlockCounters(vault, { ...vault, masterFailCount: 1 }, 1, 1);
  const secondId = await recordPendingUnlockCounters(
    vault,
    { ...vault, recoveryFailCount: 1 },
    1,
    1,
  );
  if (firstId === undefined || secondId === undefined) {
    throw new Error("expected both counter operations to be recorded");
  }
  const second = (await readPendingUnlockCounters()).find((operation) => operation.id === secondId);
  if (second === undefined) {
    throw new Error("expected the second counter operation");
  }

  await removePendingUnlockCounters(firstId);
  await updatePendingUnlockCounters(secondId, { ...second, pinDelta: 2 });

  expect(await readPendingUnlockCounters()).toEqual([
    expect.objectContaining({ id: secondId, pinDelta: 2, recoveryDelta: 1 }),
  ]);
});
