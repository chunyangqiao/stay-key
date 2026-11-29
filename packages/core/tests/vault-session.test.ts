import { expect, it } from "vitest";

import {
  createVaultService,
  createVaultSession,
  generateDek,
  type VaultSessionStorage,
} from "../src";
import { legacyVaultV1 } from "./v1-vault.fixture";

function memorySessionStorage(): VaultSessionStorage {
  let record: Awaited<ReturnType<VaultSessionStorage["read"]>>;
  let tail = Promise.resolve();
  return {
    runExclusive(action) {
      const result = tail.then(action);
      tail = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    },
    async read() {
      return record;
    },
    async write(value) {
      record = value;
    },
    async clear() {
      record = undefined;
    },
  };
}

function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

it("clears unlocked data immediately and rejects stale operations when manually locked", async () => {
  const storage = memorySessionStorage();
  const session = createVaultSession(storage, async () => legacyVaultV1);
  const stamp = session.stamp();
  const dek = await generateDek();
  const payload = { entries: [] };
  await session.setUnlockedSession({ dek, vault: legacyVaultV1, payload }, stamp);
  expect(session.isCurrent(stamp)).toBe(true);

  const locking = session.lock();
  expect(session.isCurrent(stamp)).toBe(false);
  expect(session.getState()).toMatchObject({
    unlocked: false,
    dek: undefined,
    payload: undefined,
  });
  expect(session.applyPayload(payload, legacyVaultV1, stamp)).toBe(false);
  await locking;
  expect(await storage.read()).toBeUndefined();
  expect(await session.setUnlockedSession({ dek, vault: legacyVaultV1, payload }, stamp)).toBe(
    false,
  );
});

it("keeps activity across consumers and locks at the idle deadline without reviving the session", async () => {
  let time = 10_000;
  const storage = memorySessionStorage();
  const readVault = async () => legacyVaultV1;
  const session = createVaultSession(storage, readVault, () => time);
  const background = createVaultSession(storage, readVault, () => time);
  const stamp = session.stamp();
  const dek = await generateDek();
  await session.setUnlockedSession({ dek, vault: legacyVaultV1, payload: { entries: [] } }, stamp);

  time = 129_999;
  await session.touchActivity();
  time = 249_998;
  await background.checkIdleLock();
  expect(await storage.read()).toBeDefined();

  time = 249_999;
  await background.checkIdleLock();
  expect(await storage.read()).toBeUndefined();
  await session.touchActivity();
  expect(session.isCurrent(stamp)).toBe(false);
  expect(await storage.read()).toBeUndefined();
});

it("restores a still-active session but not one past the idle deadline", async () => {
  let time = 10_000;
  const storage = memorySessionStorage();
  const readVault = async () => legacyVaultV1;
  const vault = createVaultService({ read: readVault, async write() {}, async clear() {} });
  const unlocked = await vault.unlockWithMasterPassword("246810");
  if (!unlocked.ok) {
    throw new Error("expected the v1 fixture to unlock");
  }
  const reopen = () => createVaultSession(storage, readVault, () => time);
  const initial = reopen();
  await initial.setUnlockedSession(unlocked, initial.stamp());

  time = 129_999;
  const active = reopen();
  await active.hydrate();
  expect(active.getState().payload?.entries.map((entry) => entry.id)).toEqual(["legacy-1"]);

  time = 130_000;
  const expired = reopen();
  await expired.hydrate();
  expect(expired.getState()).toMatchObject({ hydrated: true, unlocked: false, payload: undefined });
  expect(await storage.read()).toBeUndefined();
});

it("does not restore the session when a lock races with an activity write", async () => {
  const storage = memorySessionStorage();
  const readVault = async () => legacyVaultV1;
  const session = createVaultSession(storage, readVault);
  const background = createVaultSession(storage, readVault);
  const dek = await generateDek();
  await session.setUnlockedSession(
    { dek, vault: legacyVaultV1, payload: { entries: [] } },
    session.stamp(),
  );

  const { write } = storage;
  const writing = deferred();
  const resume = deferred();
  storage.write = async (record) => {
    writing.resolve();
    await resume.promise;
    await write(record);
  };
  const touching = session.touchActivity();
  await writing.promise;
  const locking = background.lock();
  resume.resolve();
  await Promise.all([touching, locking]);

  expect(await storage.read()).toBeUndefined();
});

it("discards a session write overtaken by an external lock notification", async () => {
  const storage = memorySessionStorage();
  const session = createVaultSession(storage, async () => legacyVaultV1);
  const dek = await generateDek();
  const { write } = storage;
  const writing = deferred();
  const resume = deferred();
  storage.write = async (record) => {
    writing.resolve();
    await resume.promise;
    await write(record);
  };
  const unlocking = session.setUnlockedSession(
    { dek, vault: legacyVaultV1, payload: { entries: [] } },
    session.stamp(),
  );
  await writing.promise;
  session.invalidate();
  resume.resolve();

  expect(await unlocking).toBe(false);
  expect(await storage.read()).toBeUndefined();
  expect(session.getState().unlocked).toBe(false);
});
