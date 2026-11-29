import { createVaultSession } from "@stay-key/core";
import { afterEach, expect, it, vi } from "vitest";

import {
  chromeSessionStorage,
  watchChromeSessionRemoval,
  watchChromeSystemLock,
} from "../src/shared/session/session-persistence";
import { createVault } from "../src/shared/vault/vault";
import { readPersistedVault } from "../src/shared/vault/vault-storage";

afterEach(() => {
  vi.unstubAllGlobals();
});

type StorageChanges = Record<string, chrome.storage.StorageChange>;
type IdleState = "active" | "idle" | "locked";

function installChrome() {
  let local: Record<string, unknown> = {};
  const session: Record<string, unknown> = {};
  const pendingChanges: StorageChanges[] = [];
  const storageListeners = new Set<(changes: StorageChanges) => void>();
  const idleListeners = new Set<(state: IdleState) => void>();
  vi.stubGlobal("chrome", {
    storage: {
      local: {
        get: async () => local,
        set: async (items: Record<string, unknown>) => {
          local = { ...local, ...items };
        },
      },
      session: {
        get: async () => ({ ...session }),
        set: async (items: Record<string, unknown>) => {
          const changes: StorageChanges = {};
          for (const [key, newValue] of Object.entries(items)) {
            changes[key] = { oldValue: session[key], newValue };
            session[key] = newValue;
          }
          pendingChanges.push(changes);
        },
        remove: async (key: string) => {
          const oldValue = session[key];
          if (oldValue !== undefined) {
            pendingChanges.push({ [key]: { oldValue } });
            delete session[key];
          }
        },
        onChanged: {
          addListener: storageListeners.add.bind(storageListeners),
          removeListener: storageListeners.delete.bind(storageListeners),
        },
      },
    },
    idle: {
      onStateChanged: {
        addListener: idleListeners.add.bind(idleListeners),
        removeListener: idleListeners.delete.bind(idleListeners),
      },
    },
  });

  const locks = new Map<string, Promise<void>>();
  vi.stubGlobal("navigator", {
    locks: {
      request<T>(name: string, action: () => Promise<T>): Promise<T> {
        const result = (locks.get(name) ?? Promise.resolve()).then(action);
        locks.set(
          name,
          result.then(
            () => undefined,
            () => undefined,
          ),
        );
        return result;
      },
    },
  });

  return {
    session,
    local: () => local,
    emitIdleState(state: IdleState) {
      for (const listener of idleListeners) {
        listener(state);
      }
    },
    flushStorageChanges() {
      for (const changes of pendingChanges.splice(0)) {
        for (const listener of storageListeners) {
          listener(changes);
        }
      }
    },
  };
}

async function setupSession() {
  const browser = installChrome();
  let time = 10_000;
  const now = () => time;
  const panel = createVaultSession(chromeSessionStorage, readPersistedVault, now);
  const background = createVaultSession(chromeSessionStorage, readPersistedVault, now);
  watchChromeSessionRemoval(panel.observeRemoval);
  let locking: Promise<void> | undefined;
  watchChromeSystemLock(() => {
    locking = background.lock();
  });
  const { dek, vault } = await createVault({
    pin: "123456",
    recoveryQuestion: "First pet",
    recoveryAnswer: "Mochi the cat",
  });
  const unlocked = { dek, vault, payload: { entries: [] } };
  const stamp = panel.stamp();
  await panel.setUnlockedSession(unlocked, stamp);
  browser.flushStorageChanges();

  return {
    browser,
    panel,
    stamp,
    locking: () => locking,
    unlockAgain() {
      time += 1;
      return panel.setUnlockedSession(unlocked, panel.stamp());
    },
  };
}

it("keeps only the DEK and activity in session storage and invalidates the panel when the OS lock notification arrives", async () => {
  const { browser, panel, stamp, locking } = await setupSession();
  expect(browser.session).toEqual({
    "stay-key.unlocked-session": {
      dekRaw: expect.any(String),
      lastActivityAt: 10_000,
      unlockedAt: 10_000,
      sessionId: expect.any(String),
    },
  });
  const record = await chromeSessionStorage.read();
  if (!record) {
    throw new Error("expected an unlocked session in Chrome session storage");
  }
  expect(JSON.stringify(browser.local())).not.toContain(record.dekRaw);

  browser.emitIdleState("idle");
  expect(locking()).toBeUndefined();
  expect(panel.isCurrent(stamp)).toBe(true);

  browser.emitIdleState("locked");
  await expect(locking()).resolves.toBeUndefined();
  expect(browser.session).toEqual({});
  expect(panel.isCurrent(stamp)).toBe(true);

  browser.flushStorageChanges();
  expect(panel.getState()).toMatchObject({ unlocked: false, dek: undefined, payload: undefined });
  expect(panel.isCurrent(stamp)).toBe(false);
});

it("denies operations queued behind a background lock before storage notifies the panel", async () => {
  const { browser, panel, stamp, locking } = await setupSession();
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const holding = chromeSessionStorage.runExclusive(() => held);
  browser.emitIdleState("locked");
  const lock = locking();

  const useVault = vi.fn(async () => true);
  const operation = panel.runUnlocked(stamp, useVault);
  try {
    expect(await chromeSessionStorage.read()).toBeDefined();
  } finally {
    release();
  }
  await holding;
  await expect(lock).resolves.toBeUndefined();
  expect(browser.session).toEqual({});
  expect(await operation).toBeUndefined();
  expect(useVault).not.toHaveBeenCalled();
  expect(panel.getState()).toMatchObject({ unlocked: false, dek: undefined, payload: undefined });
});

it("does not invalidate a new unlock when an earlier removal notification is finally delivered", async () => {
  const { browser, panel, unlockAgain } = await setupSession();
  await panel.lock();
  expect(browser.session).toEqual({});

  const newStamp = panel.stamp();
  expect(await unlockAgain()).toBe(true);
  browser.flushStorageChanges();

  expect(panel.isCurrent(newStamp)).toBe(true);
  expect(await panel.runUnlocked(newStamp, async () => "authorized")).toBe("authorized");
});
