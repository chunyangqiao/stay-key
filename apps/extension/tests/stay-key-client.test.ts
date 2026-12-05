import { afterEach, expect, it, vi } from "vitest";

import { createLocalVault } from "./chrome-runtime";
import { startTestService, stopTestServices } from "./desktop-service-harness";
import { createWebLocksStub } from "./web-locks-stub";

import type { DesktopMigration } from "../src/shared/sync/desktop-migration";
import type { MigrationState } from "@stay-key/ui/client";

type MessageListener = (
  message: unknown,
  sender: unknown,
  sendResponse: (response: unknown) => void,
) => boolean;

const ONBOARDING = {
  pin: "123456",
  recoveryQuestion: "First pet",
  recoveryAnswer: "Mochi the cat",
};

function installRuntime({
  queryTabs = async (): Promise<Array<{ url: string }>> => [
    { url: "https://www.example.com/login" },
  ],
}: {
  queryTabs?: () => Promise<Array<{ url: string }>>;
} = {}) {
  vi.resetModules();
  const listeners = new Set<MessageListener>();
  let local: Record<string, unknown> = {};
  let session: Record<string, unknown> = {};
  let offscreenOpen = false;
  const writeClipboard = vi.fn<() => boolean>(() => true);
  vi.stubGlobal("navigator", {
    locks: createWebLocksStub(),
  });
  vi.stubGlobal("chrome", {
    offscreen: {
      Reason: { CLIPBOARD: "CLIPBOARD" },
      createDocument: async () => {
        offscreenOpen = true;
      },
    },
    storage: {
      local: {
        get: async () => local,
        set: async (items: Record<string, unknown>) => {
          local = { ...local, ...items };
        },
        remove: async (key: string) => {
          delete local[key];
        },
      },
      session: {
        get: async () => session,
        set: async (items: Record<string, unknown>) => {
          session = { ...session, ...items };
        },
        remove: async (key: string) => {
          delete session[key];
        },
        onChanged: {
          addListener: () => undefined,
          removeListener: () => undefined,
        },
      },
    },
    tabs: {
      query: queryTabs,
      onActivated: { addListener: () => undefined },
      onUpdated: { addListener: () => undefined },
    },
    runtime: {
      ContextType: { OFFSCREEN_DOCUMENT: "OFFSCREEN_DOCUMENT" },
      getManifest: () => ({ version: "0.2.0", version_name: "0.2.0" }),
      getURL: (path: string) => `chrome-extension://test/${path}`,
      getContexts: async () => (offscreenOpen ? [{}] : []),
      onMessage: {
        addListener: (next: MessageListener) => listeners.add(next),
        removeListener: (next: MessageListener) => listeners.delete(next),
      },
      sendMessage: (message: unknown) =>
        new Promise((resolve, reject) => {
          if (
            offscreenOpen &&
            typeof message === "object" &&
            message !== null &&
            "target" in message &&
            message.target === "offscreen-clipboard"
          ) {
            resolve(writeClipboard());
            return;
          }
          let handled = false;
          for (const listener of listeners) {
            handled = listener(message, {}, resolve) || handled;
          }
          if (!handled) {
            reject(new Error("Message was not handled"));
          }
        }),
    },
  });
  return {
    local: () => local,
    writeClipboard,
    emit(message: unknown) {
      for (const listener of listeners) {
        listener(message, {}, () => undefined);
      }
    },
  };
}

async function seedLegacyVault(): Promise<void> {
  await createLocalVault(ONBOARDING);
}

afterEach(async () => {
  vi.unstubAllGlobals();
  await stopTestServices();
});

it("unlocks and locks a legacy local vault without exposing key material", async () => {
  let releaseQuery!: () => void;
  const queryGate = new Promise<void>((resolve) => {
    releaseQuery = resolve;
  });
  let readUnlocked = () => false;
  let unlockedAtQuery: boolean | undefined;
  const queryTabs = vi.fn(async () => {
    unlockedAtQuery = readUnlocked();
    await queryGate;
    return [{ url: "https://www.example.com/login" }];
  });
  const runtime = installRuntime({ queryTabs });
  await seedLegacyVault();
  const { registerVaultMessages } = await import("../src/background/messages");
  const { createChromeStayKeyClient } = await import("../src/shared/stay-key-client");
  const unsubscribe = registerVaultMessages();
  try {
    const client = createChromeStayKeyClient();
    readUnlocked = () => client.getSnapshot().unlocked;
    await client.hydrate();
    expect(client.getSnapshot()).toMatchObject({
      hasVault: true,
      unlocked: false,
      sync: { status: "local-only" },
    });
    await expect(client.createVault({ ...ONBOARDING, pin: "654321" })).rejects.toThrow("Desktop");
    await expect(client.unlockWithPin("123456")).resolves.toEqual({ ok: true });
    expect(client.getSnapshot()).toMatchObject({ hasVault: true, unlocked: true });
    expect(JSON.stringify(client.getSnapshot())).not.toContain("wrappedDek");
    await client.lock();
    expect(client.getSnapshot()).toMatchObject({
      unlocked: false,
      entries: [],
      lockReason: "user",
    });
    await expect(client.unlockWithPin("000000")).resolves.toMatchObject({
      ok: false,
      reason: "wrong-secret",
      remainingAttempts: 4,
    });
    const unlocking = client.unlockWithPin("123456");
    const hostRequest = client.getActiveHost();
    try {
      await unlocking;
      await vi.waitFor(() => expect(queryTabs).toHaveBeenCalledTimes(1));
      expect(unlockedAtQuery).toBe(true);
    } finally {
      releaseQuery();
    }
    await expect(hostRequest).resolves.toBe("example.com");
    expect(client.getSnapshot().unlocked).toBe(true);
    expect(client.getSnapshot().lockReason).toBeUndefined();
    runtime.emit({
      type: "state",
      channel: "stay-key:client",
      revision: 0,
      state: { ...client.getSnapshot(), unlocked: false, entries: [] },
    });
    expect(client.getSnapshot().unlocked).toBe(true);
  } finally {
    unsubscribe();
  }
});

it("routes entries, settings, clipboard, and current-site commands through background", async () => {
  const { writeClipboard } = installRuntime();
  await seedLegacyVault();
  const { registerVaultMessages } = await import("../src/background/messages");
  const { createChromeStayKeyClient } = await import("../src/shared/stay-key-client");
  const unsubscribe = registerVaultMessages();
  try {
    const client = createChromeStayKeyClient();
    await client.hydrate();
    await client.unlockWithPin("123456");
    const beforeActivity = await chrome.storage.session.get("stay-key.unlocked-session");
    await new Promise((resolve) => setTimeout(resolve, 5));
    await client.touchActivity();
    const afterActivity = await chrome.storage.session.get("stay-key.unlocked-session");
    const before = beforeActivity["stay-key.unlocked-session"] as { lastActivityAt: number };
    const after = afterActivity["stay-key.unlocked-session"] as { lastActivityAt: number };
    expect(after.lastActivityAt).toBeGreaterThan(before.lastActivityAt);
    const entries = [
      {
        id: "entry-1",
        host: "example.com",
        username: "alice",
        password: "secret",
        tags: [],
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    const sessionId = client.getSnapshot().sessionId;
    if (sessionId === undefined) throw new Error("expected an unlocked session");
    const storedSession = await chrome.storage.session.get("stay-key.unlocked-session");
    const stored = storedSession["stay-key.unlocked-session"] as { sessionId: string };
    expect(stored.sessionId).toBe(sessionId);
    await expect(client.saveEntries(entries, sessionId)).resolves.toBe(true);
    expect(client.getSnapshot().entries).toEqual(entries);
    await expect(client.updateSettings({ listMaskEnabled: false })).resolves.toBe(true);
    expect(client.getSnapshot().settings.listMaskEnabled).toBe(false);
    await expect(client.copyText("secret")).resolves.toBeUndefined();
    writeClipboard.mockReturnValueOnce(false);
    await expect(client.copyText("secret")).rejects.toThrow();
    await client.lock();
    await expect(client.copyText("secret")).rejects.toThrow("会话未解锁");
    expect(writeClipboard).toHaveBeenCalledTimes(2);
    await expect(client.unlockWithPin(ONBOARDING.pin)).resolves.toEqual({ ok: true });
    await expect(client.getActiveHost()).resolves.toBe("example.com");
    expect(client.getSnapshot().activeHost).toBe("example.com");
    await expect(client.resetPin("654321")).resolves.toBe(true);
    await expect(client.updateRecoveryCredentials("Second pet", "Mochi again")).resolves.toBe(true);
    expect(client.getSnapshot().recoveryQuestion).toBe("Second pet");
    await client.lock();
    await expect(client.saveEntries(entries, sessionId)).resolves.toBe(false);
    await expect(client.isAuthorized(sessionId)).resolves.toBe(false);
    await expect(client.unlockWithPin("654321")).resolves.toEqual({ ok: true });
    expect(client.getSnapshot().sessionId).not.toBe(sessionId);
    await expect(client.saveEntries(entries, sessionId)).resolves.toBe(false);
  } finally {
    unsubscribe();
  }
});

it("publishes PIN cooldown after failed unlock attempts", async () => {
  installRuntime();
  await seedLegacyVault();
  const { registerVaultMessages } = await import("../src/background/messages");
  const { createChromeStayKeyClient } = await import("../src/shared/stay-key-client");
  const unsubscribe = registerVaultMessages();
  try {
    const client = createChromeStayKeyClient();
    await client.hydrate();
    for (let attempt = 0; attempt < 4; attempt++) {
      await client.unlockWithPin("000000");
    }
    await expect(client.unlockWithPin("000000")).resolves.toMatchObject({
      ok: false,
      reason: "cooldown",
    });
    expect(client.getSnapshot().pinCooldownUntil).toBeGreaterThan(Date.now());
  } finally {
    unsubscribe();
  }
});

it("keeps accepting state after the background worker restarts", async () => {
  installRuntime();
  await seedLegacyVault();
  const firstWorker = await import("../src/background/messages");
  const { createChromeStayKeyClient } = await import("../src/shared/stay-key-client");
  const stopFirst = firstWorker.registerVaultMessages();
  const client = createChromeStayKeyClient();
  await client.hydrate();
  await client.unlockWithPin("123456");
  stopFirst();

  vi.resetModules();
  const secondWorker = await import("../src/background/messages");
  const onState = vi.fn();
  const stopObserving = client.subscribe(onState);
  const stopSecond = secondWorker.registerVaultMessages();
  try {
    await vi.waitFor(() => expect(onState).toHaveBeenCalled());
    expect(client.getSnapshot().unlocked).toBe(true);
    await client.lock();
    expect(client.getSnapshot().unlocked).toBe(false);
  } finally {
    stopObserving();
    stopSecond();
  }
});

it("keeps an unpaired extension in the connection wizard instead of creating a local vault", async () => {
  installRuntime();
  const { registerVaultMessages } = await import("../src/background/messages");
  const { createChromeStayKeyClient } = await import("../src/shared/stay-key-client");
  const unsubscribe = registerVaultMessages();
  try {
    const client = createChromeStayKeyClient();
    await client.hydrate();
    expect(client.getSnapshot()).toMatchObject({
      hydrated: true,
      hasVault: false,
      unlocked: false,
      sync: { status: "unpaired" },
    });
    await expect(client.createVault(ONBOARDING)).rejects.toThrow("Desktop");
    expect(client.getSnapshot()).toMatchObject({ hasVault: false, unlocked: false });
  } finally {
    unsubscribe();
  }
});

it("pairs through the background and restores the connection after a worker restart", async () => {
  installRuntime();
  const service = await startTestService();
  const { createDesktopConnection } = await import("../src/shared/sync/desktop-connection");
  const { readDesktopCredential, removeDesktopCredential, writeDesktopCredential } =
    await import("../src/shared/sync/desktop-credential");
  const { registerVaultMessages } = await import("../src/background/messages");
  const { createChromeStayKeyClient } = await import("../src/shared/stay-key-client");

  function connection() {
    return createDesktopConnection({
      readCredential: readDesktopCredential,
      writeCredential: writeDesktopCredential,
      clearRevokedPairing: removeDesktopCredential,
      serviceUrl: service.url,
    });
  }

  const first = connection();
  const stopFirst = registerVaultMessages({ connection: first });
  try {
    const client = createChromeStayKeyClient();
    await client.hydrate();
    expect(client.getSnapshot().sync.status).toBe("unpaired");

    await expect(client.pairDesktop?.(" ABCd-2345 ")).resolves.toEqual({ ok: true });
    expect(service.pairings).toEqual(["ABCD2345"]);
    await vi.waitFor(() => expect(client.getSnapshot().sync.status).toBe("connected"));
  } finally {
    stopFirst();
    first.stop();
  }

  vi.resetModules();
  const secondWorker = await import("../src/background/messages");
  const restarted = connection();
  const stopSecond = secondWorker.registerVaultMessages({ connection: restarted });
  try {
    const reopenedSidePanel = createChromeStayKeyClient();
    await reopenedSidePanel.hydrate();
    await vi.waitFor(() => expect(reopenedSidePanel.getSnapshot().sync.status).toBe("connected"));
    expect(service.pairings).toHaveLength(1);
    expect(service.tokens).toEqual(["token-1", "token-1"]);
  } finally {
    stopSecond();
    restarted.stop();
  }
});

it("rejects malformed client responses before publishing state", async () => {
  installRuntime();
  const { createChromeStayKeyClient } = await import("../src/shared/stay-key-client");
  vi.spyOn(chrome.runtime, "sendMessage").mockResolvedValueOnce({
    ok: true,
    state: {},
    revision: 1,
  } as never);
  const client = createChromeStayKeyClient();
  await expect(client.hydrate()).rejects.toThrow();
  expect(client.getSnapshot().hydrated).toBe(false);
});

it("rejects malformed runtime requests without exposing internals", async () => {
  installRuntime();
  const { registerVaultMessages } = await import("../src/background/messages");
  const unsubscribe = registerVaultMessages();
  try {
    await expect(chrome.runtime.sendMessage({ type: "unlock-pin", pin: 123456 })).rejects.toThrow(
      "Message was not handled",
    );
  } finally {
    unsubscribe();
  }
});

it("hydrates the observable client state through the runtime message seam", async () => {
  installRuntime();
  const { registerVaultMessages } = await import("../src/background/messages");
  const { createChromeStayKeyClient } = await import("../src/shared/stay-key-client");
  const unsubscribe = registerVaultMessages();
  try {
    const client = createChromeStayKeyClient();
    const states: boolean[] = [];
    const stop = client.subscribe(() => states.push(client.getSnapshot().hydrated));
    await client.hydrate();
    expect(client.getSnapshot()).toMatchObject({
      hydrated: true,
      hasVault: false,
      unlocked: false,
      entries: [],
      sync: { status: "unpaired" },
      appInfo: { version: "0.2.0" },
    });
    expect(states).toContain(true);
    stop();
  } finally {
    unsubscribe();
  }
});

it("exposes migration state and routes refresh and retry through the background", async () => {
  installRuntime();
  await seedLegacyVault();
  const { registerVaultMessages } = await import("../src/background/messages");
  const { createChromeStayKeyClient } = await import("../src/shared/stay-key-client");

  const listeners = new Set<() => void>();
  let state: MigrationState = { status: "failed", reason: "unavailable" };
  const publish = (next: MigrationState) => {
    state = next;
    for (const listener of listeners) {
      listener();
    }
  };
  const migration: DesktopMigration = {
    init: vi.fn(async () => undefined),
    getState: () => state,
    start: vi.fn(async () => publish({ status: "pending", migrationId: "m-1" })),
    refresh: vi.fn(async () => publish({ status: "completed", source: "extension" })),
    retry: vi.fn(async () => publish({ status: "pending", migrationId: "m-2" })),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const unsubscribe = registerVaultMessages({ migration });
  try {
    const client = createChromeStayKeyClient();
    await client.hydrate();
    expect(client.getSnapshot().migration).toEqual({
      status: "failed",
      reason: "unavailable",
    });

    await client.refreshMigration?.();
    expect(migration.refresh).toHaveBeenCalledTimes(1);
    expect(client.getSnapshot().migration).toEqual({
      status: "completed",
      source: "extension",
    });

    await client.retryMigration?.();
    expect(migration.retry).toHaveBeenCalledTimes(1);
    expect(client.getSnapshot().migration).toEqual({ status: "pending", migrationId: "m-2" });
  } finally {
    unsubscribe();
  }
});
