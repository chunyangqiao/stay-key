import { afterEach, expect, it, vi } from "vitest";

import { connectClient, installRuntime, pairedClient } from "./chrome-runtime";
import {
  encryptedEnvelope,
  remoteUpdate,
  startTestService,
  stopTestServices,
} from "./desktop-service-harness";

import type { VaultEntry } from "@stay-key/core";

const ENTRY: VaultEntry = {
  id: "entry-1",
  host: "example.com",
  username: "alice",
  password: "secret",
  tags: [],
  updatedAt: "2026-01-01T00:00:00.000Z",
};

afterEach(async () => {
  vi.unstubAllGlobals();
  await stopTestServices();
});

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
    await expect(client.updateSettings({ idleLockMs: 60_000 })).rejects.toThrow(/只读/);
    await expect(client.resetPin("654321")).rejects.toThrow(/只读/);
    await expect(client.updateRecoveryCredentials("Q", "answer-123")).rejects.toThrow(/只读/);
    await expect(client.updateSettings({ listMaskEnabled: false })).resolves.toBe(true);
    expect(client.getSnapshot().settings.listMaskEnabled).toBe(false);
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

it("clears the Desktop pairing, cached vault and unlock session on reconnect after revocation", async () => {
  const { local } = installRuntime();
  const service = await startTestService(undefined, await encryptedEnvelope("123456", [ENTRY]));
  const first = await pairedClient(service.url);
  try {
    await vi.waitFor(() => expect(first.client.getSnapshot().sync.cachedAt).toBeTypeOf("number"));
    await expect(first.client.unlockWithPin("123456")).resolves.toEqual({ ok: true });
  } finally {
    first.unsubscribe();
    first.connection.stop();
  }

  service.revokePairing();
  expect(local()["stay-key.desktop-credential"]).toBeDefined();
  expect(local()["stay-key.vault"]).toBeDefined();

  vi.resetModules();
  const reconnecting = await connectClient(service.url);
  try {
    await vi.waitFor(() =>
      expect(reconnecting.client.getSnapshot()).toMatchObject({
        hasVault: false,
        unlocked: false,
        entries: [],
        sync: { status: "unpaired" },
      }),
    );
    expect(local()).not.toHaveProperty("stay-key.desktop-credential");
    expect(local()).not.toHaveProperty("stay-key.sync-cache");
    expect(local()).not.toHaveProperty("stay-key.vault");
    expect(local()).not.toHaveProperty("stay-key.desktop-migration");
  } finally {
    reconnecting.unsubscribe();
    reconnecting.connection.stop();
  }

  vi.resetModules();
  const restarted = await connectClient(service.url);
  try {
    expect(restarted.client.getSnapshot()).toMatchObject({
      hasVault: false,
      unlocked: false,
      sync: { status: "unpaired" },
    });
  } finally {
    restarted.unsubscribe();
    restarted.connection.stop();
  }
});

it("clears a revoked connection without deleting a vault that has not migrated", async () => {
  const { local } = installRuntime();
  const { createVault } = await import("../src/shared/vault/vault");
  await createVault({
    pin: "123456",
    recoveryQuestion: "First pet",
    recoveryAnswer: "Mochi the cat",
  });
  const service = await startTestService(undefined, await encryptedEnvelope("654321", [ENTRY]));
  const { client, connection, unsubscribe } = await pairedClient(service.url);
  try {
    await vi.waitFor(() => expect(client.getSnapshot().sync.cachedAt).toBeTypeOf("number"));
    expect(client.getSnapshot().migration?.status).toBe("pending");
    const originalVault = local()["stay-key.vault"];
    expect(originalVault).toBeDefined();

    service.revokePairing();
    await vi.waitFor(() =>
      expect(client.getSnapshot()).toMatchObject({
        hasVault: true,
        unlocked: false,
        sync: { status: "local-only" },
        migration: { status: "required" },
      }),
    );
    expect(local()["stay-key.vault"]).toEqual(originalVault);
    expect(local()).not.toHaveProperty("stay-key.sync-cache");
    await expect(client.unlockWithPin("123456")).resolves.toEqual({ ok: true });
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

it("applies a same-key remote update to the unlocked session without locking it", async () => {
  installRuntime();
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, envelope);
  const { client, connection, unsubscribe } = await pairedClient(service.url);
  try {
    await vi.waitFor(() => expect(client.getSnapshot().hasVault).toBe(true));
    await client.unlockWithPin("123456");
    expect(client.getSnapshot().unlocked).toBe(true);

    const remoteEntry = { ...ENTRY, id: "entry-2", host: "remote.example" };
    service.setEnvelope(await remoteUpdate(envelope, "123456", [ENTRY, remoteEntry], 2));
    await vi.waitFor(() => expect(connection.getState().syncRevision).toBe(2));
    await vi.waitFor(() => expect(client.getSnapshot().entries).toEqual([ENTRY, remoteEntry]));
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
