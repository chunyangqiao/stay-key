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

it("keeps only the DEK and activity in session storage and invalidates the panel on a background OS lock", async () => {
  let local: Record<string, unknown> = {};
  const session: Record<string, unknown> = {};
  const storageListeners = new Set<
    (changes: Record<string, chrome.storage.StorageChange>) => void
  >();
  const idleListeners = new Set<(state: "active" | "idle" | "locked") => void>();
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
        set: async (items: Record<string, unknown>) => Object.assign(session, items),
        remove: async (key: string) => {
          const oldValue = session[key];
          delete session[key];
          for (const listener of storageListeners) {
            listener({ [key]: { oldValue } });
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
  vi.stubGlobal("navigator", {
    locks: { request: async (_name: string, action: () => Promise<unknown>) => action() },
  });

  const panel = createVaultSession(chromeSessionStorage, readPersistedVault, () => 10_000);
  const background = createVaultSession(chromeSessionStorage, readPersistedVault, () => 10_000);
  const stopWatchingRemoval = watchChromeSessionRemoval(panel.observeRemoval);
  let locking: Promise<void> | undefined;
  const stopWatchingSystemLock = watchChromeSystemLock(() => {
    locking = background.lock();
  });
  const { dek, vault } = await createVault({
    masterPassword: "123456",
    recoveryQuestion: "First pet",
    recoveryAnswer: "Mochi the cat",
  });
  const stamp = panel.stamp();
  await panel.setUnlockedSession({ dek, vault, payload: { entries: [] } }, stamp);

  expect(session).toEqual({
    "stay-key.unlocked-session": {
      dekRaw: expect.any(String),
      lastActivityAt: 10_000,
      unlockedAt: 10_000,
    },
  });
  const record = await chromeSessionStorage.read();
  if (!record) {
    throw new Error("expected an unlocked session in Chrome session storage");
  }
  expect(JSON.stringify(local)).not.toContain(record.dekRaw);

  for (const listener of idleListeners) {
    listener("idle");
  }
  expect(locking).toBeUndefined();
  expect(panel.isCurrent(stamp)).toBe(true);

  for (const listener of idleListeners) {
    listener("locked");
  }
  expect(locking).toBeDefined();
  await locking;
  expect(session).toEqual({});
  expect(panel.getState()).toMatchObject({ unlocked: false, dek: undefined, payload: undefined });
  expect(panel.isCurrent(stamp)).toBe(false);
  stopWatchingSystemLock();
  stopWatchingRemoval();
});
