import { afterEach, expect, it, vi } from "vitest";

type MessageListener = (
  message: unknown,
  sender: unknown,
  sendResponse: (response: unknown) => void,
) => boolean;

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
  vi.stubGlobal("navigator", {
    clipboard: { writeText: vi.fn(async () => undefined), readText: vi.fn(async () => "") },
    locks: { request: <T>(_name: string, action: () => Promise<T>) => action() },
  });
  vi.stubGlobal("chrome", {
    storage: {
      local: {
        get: async () => local,
        set: async (items: Record<string, unknown>) => {
          local = { ...local, ...items };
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
      getManifest: () => ({ version: "0.2.0", version_name: "0.2.0" }),
      onMessage: {
        addListener: (next: MessageListener) => listeners.add(next),
        removeListener: (next: MessageListener) => listeners.delete(next),
      },
      sendMessage: (message: unknown) =>
        new Promise((resolve, reject) => {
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
    emit(message: unknown) {
      for (const listener of listeners) {
        listener(message, {}, () => undefined);
      }
    },
  };
}

it("creates, unlocks, and locks the vault without exposing key material", async () => {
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
  const { registerVaultMessages } = await import("../src/background/messages");
  const { createChromeStayKeyClient } = await import("../src/shared/stay-key-client");
  const unsubscribe = registerVaultMessages();
  try {
    const client = createChromeStayKeyClient();
    readUnlocked = () => client.getSnapshot().unlocked;
    await client.hydrate();
    await client.createVault({
      pin: "123456",
      recoveryQuestion: "First pet",
      recoveryAnswer: "Mochi the cat",
    });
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
  installRuntime();
  const { registerVaultMessages } = await import("../src/background/messages");
  const { createChromeStayKeyClient } = await import("../src/shared/stay-key-client");
  const unsubscribe = registerVaultMessages();
  try {
    const client = createChromeStayKeyClient();
    await client.hydrate();
    await client.createVault({
      pin: "123456",
      recoveryQuestion: "First pet",
      recoveryAnswer: "Mochi the cat",
    });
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
    await client.copyText("secret");
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith("secret");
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
  const { registerVaultMessages } = await import("../src/background/messages");
  const { createChromeStayKeyClient } = await import("../src/shared/stay-key-client");
  const unsubscribe = registerVaultMessages();
  try {
    const client = createChromeStayKeyClient();
    await client.hydrate();
    await client.createVault({
      pin: "123456",
      recoveryQuestion: "First pet",
      recoveryAnswer: "Mochi the cat",
    });
    await client.lock();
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
  const firstWorker = await import("../src/background/messages");
  const { createChromeStayKeyClient } = await import("../src/shared/stay-key-client");
  const stopFirst = firstWorker.registerVaultMessages();
  const client = createChromeStayKeyClient();
  await client.hydrate();
  await client.createVault({
    pin: "123456",
    recoveryQuestion: "First pet",
    recoveryAnswer: "Mochi the cat",
  });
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

afterEach(() => {
  vi.unstubAllGlobals();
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
      sync: { status: "local-only" },
      appInfo: { version: "0.2.0" },
    });
    expect(states).toContain(true);
    stop();
  } finally {
    unsubscribe();
  }
});
