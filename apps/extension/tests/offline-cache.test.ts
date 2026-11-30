import { afterEach, expect, it, vi } from "vitest";

import { encryptedEnvelope, startTestService, stopTestServices } from "./desktop-service-harness";

import type { VaultEntry } from "@stay-key/core";

type MessageListener = (
  message: unknown,
  sender: unknown,
  sendResponse: (response: unknown) => void,
) => boolean;

const ENTRY: VaultEntry = {
  id: "entry-1",
  host: "example.com",
  username: "alice",
  password: "secret",
  tags: [],
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function installRuntime() {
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
        onChanged: { addListener: () => undefined, removeListener: () => undefined },
      },
    },
    tabs: {
      query: async () => [{ url: "https://www.example.com/login" }],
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
  return { local: () => local };
}

afterEach(async () => {
  vi.unstubAllGlobals();
  await stopTestServices();
});

async function pairedClient(serviceUrl: string) {
  const { createChromeDesktopConnection } =
    await import("../src/shared/sync/chrome-desktop-connection");
  const { createChromeDesktopMigration } =
    await import("../src/shared/sync/chrome-desktop-migration");
  const { registerVaultMessages } = await import("../src/background/messages");
  const { createChromeStayKeyClient } = await import("../src/shared/stay-key-client");
  const connection = createChromeDesktopConnection(serviceUrl);
  const migration = createChromeDesktopMigration(serviceUrl);
  const unsubscribe = registerVaultMessages({ connection, migration });
  const client = createChromeStayKeyClient();
  await client.hydrate();
  await expect(client.pairDesktop?.("ABCD2345")).resolves.toEqual({ ok: true });
  return { client, connection, unsubscribe };
}

it("a paired fresh install unlocks the cached vault and reads entries", async () => {
  installRuntime();
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, envelope);
  const { client, connection, unsubscribe } = await pairedClient(service.url);
  try {
    await vi.waitFor(() => expect(client.getSnapshot().hasVault).toBe(true));
    await vi.waitFor(() => expect(client.getSnapshot().sync.status).toBe("connected"));
    expect(client.getSnapshot().sync.cachedAt).toBeTypeOf("number");

    await expect(client.unlockWithPin("123456")).resolves.toEqual({ ok: true });
    expect(client.getSnapshot().entries).toEqual([ENTRY]);
    expect(client.getSnapshot().sync.readOnly).toBe(false);
  } finally {
    unsubscribe();
    connection.stop();
  }
});

it("an unlocked session reads the cache but rejects writes while Desktop is offline", async () => {
  installRuntime();
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, envelope);
  const { client, connection, unsubscribe } = await pairedClient(service.url);
  try {
    await vi.waitFor(() => expect(client.getSnapshot().hasVault).toBe(true));
    await client.unlockWithPin("123456");
    const sessionId = client.getSnapshot().sessionId;
    if (sessionId === undefined) {
      throw new Error("expected an unlocked session");
    }

    await service.stop();
    await vi.waitFor(() => expect(client.getSnapshot().sync.status).toBe("disconnected"));
    expect(client.getSnapshot().sync.readOnly).toBe(true);
    expect(client.getSnapshot().entries).toEqual([ENTRY]);

    await expect(client.saveEntries([ENTRY], sessionId)).rejects.toThrow(/只读/);
    await expect(client.updateSettings({ listMaskEnabled: false })).rejects.toThrow(/只读/);
    await expect(client.resetPin("654321")).rejects.toThrow(/只读/);
    await expect(client.updateRecoveryCredentials("Q", "answer-123")).rejects.toThrow(/只读/);
    expect(client.getSnapshot().entries).toEqual([ENTRY]);
  } finally {
    unsubscribe();
    connection.stop();
  }
});

it("a locked session still requires the PIN while Desktop is offline", async () => {
  installRuntime();
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, envelope);
  const { client, connection, unsubscribe } = await pairedClient(service.url);
  try {
    await vi.waitFor(() => expect(client.getSnapshot().hasVault).toBe(true));
    await service.stop();
    await vi.waitFor(() => expect(client.getSnapshot().sync.status).toBe("disconnected"));
    expect(client.getSnapshot().unlocked).toBe(false);

    await expect(client.unlockWithPin("000000")).resolves.toMatchObject({
      ok: false,
      reason: "wrong-secret",
    });
    expect(client.getSnapshot().unlocked).toBe(false);
    expect(client.getSnapshot().entries).toEqual([]);

    await expect(client.unlockWithPin("123456")).resolves.toEqual({ ok: true });
    expect(client.getSnapshot().entries).toEqual([ENTRY]);
  } finally {
    unsubscribe();
    connection.stop();
  }
});

it("writes resume after the service recovers and the client refreshes", async () => {
  installRuntime();
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, envelope);
  const { client, connection, unsubscribe } = await pairedClient(service.url);
  try {
    await vi.waitFor(() => expect(client.getSnapshot().hasVault).toBe(true));
    await client.unlockWithPin("123456");
    const sessionId = client.getSnapshot().sessionId;
    if (sessionId === undefined) {
      throw new Error("expected an unlocked session");
    }

    service.dropConnections();
    await vi.waitFor(() => expect(client.getSnapshot().sync.status).toBe("disconnected"));
    await expect(client.saveEntries([ENTRY], sessionId)).rejects.toThrow(/只读/);

    await client.refreshSync?.();
    await vi.waitFor(() => expect(client.getSnapshot().sync.status).toBe("connected"));
    expect(client.getSnapshot().sync.readOnly).toBe(false);
    await expect(client.saveEntries([ENTRY], sessionId)).resolves.toBe(true);
  } finally {
    unsubscribe();
    connection.stop();
  }
});

it("does not lock an unlocked session when Desktop publishes a new envelope", async () => {
  installRuntime();
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, envelope);
  const { client, connection, unsubscribe } = await pairedClient(service.url);
  try {
    await vi.waitFor(() => expect(client.getSnapshot().hasVault).toBe(true));
    await client.unlockWithPin("123456");
    expect(client.getSnapshot().unlocked).toBe(true);

    const updated = await encryptedEnvelope("123456", [ENTRY], 2);
    service.setEnvelope(updated);
    await vi.waitFor(() => expect(connection.getState().syncRevision).toBe(2));
    expect(client.getSnapshot().unlocked).toBe(true);
  } finally {
    unsubscribe();
    connection.stop();
  }
});

it("keeps a legacy vault awaiting migration instead of overwriting it with the Desktop cache", async () => {
  installRuntime();
  const { createVault } = await import("../src/shared/vault/vault");
  await createVault({
    pin: "123456",
    recoveryQuestion: "First pet",
    recoveryAnswer: "Mochi the cat",
  });
  const desktopEnvelope = await encryptedEnvelope("654321", [ENTRY]);
  const service = await startTestService(undefined, desktopEnvelope);
  const { client, connection, unsubscribe } = await pairedClient(service.url);
  try {
    await vi.waitFor(() => expect(client.getSnapshot().sync.status).toBe("connected"));
    await vi.waitFor(() => expect(service.migrations.length).toBeGreaterThan(0));

    await expect(client.unlockWithPin("123456")).resolves.toEqual({ ok: true });
    expect(client.getSnapshot().migration?.status).not.toBe("completed");
  } finally {
    unsubscribe();
    connection.stop();
  }
});

it("does not re-migrate a vault received from the Desktop cache after a worker restart", async () => {
  installRuntime();
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, envelope);
  const first = await pairedClient(service.url);
  try {
    await vi.waitFor(() => expect(first.client.getSnapshot().hasVault).toBe(true));
    await vi.waitFor(() => expect(first.client.getSnapshot().sync.status).toBe("connected"));
    expect(service.migrations).toEqual([]);
  } finally {
    first.unsubscribe();
    first.connection.stop();
  }

  vi.resetModules();
  const { createChromeDesktopConnection } =
    await import("../src/shared/sync/chrome-desktop-connection");
  const { createChromeDesktopMigration } =
    await import("../src/shared/sync/chrome-desktop-migration");
  const { registerVaultMessages } = await import("../src/background/messages");
  const { createChromeStayKeyClient } = await import("../src/shared/stay-key-client");
  const restarted = createChromeDesktopConnection(service.url);
  const restartedMigration = createChromeDesktopMigration(service.url);
  const unsubscribe = registerVaultMessages({
    connection: restarted,
    migration: restartedMigration,
  });
  try {
    const client = createChromeStayKeyClient();
    await client.hydrate();
    await vi.waitFor(() => expect(client.getSnapshot().hasVault).toBe(true));
    expect(service.migrations).toEqual([]);
    await expect(client.unlockWithPin("123456")).resolves.toEqual({ ok: true });
  } finally {
    unsubscribe();
    restarted.stop();
  }
});
