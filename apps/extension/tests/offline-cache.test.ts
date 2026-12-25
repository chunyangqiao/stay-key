import { SYNC_PROTOCOL_VERSION } from "@stay-key/protocol";
import { afterEach, expect, it, vi } from "vitest";

import { connectClient, createLocalVault, installRuntime, pairedClient } from "./chrome-runtime";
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

it("blocks re-pairing while a migrated cache is disconnected", async () => {
  installRuntime();
  const service = await startTestService(undefined, await encryptedEnvelope("123456", [ENTRY]));
  const { client, connection, unsubscribe } = await pairedClient(service.url);
  try {
    await vi.waitFor(() => expect(client.getSnapshot().sync.status).toBe("connected"));
    service.dropConnections();
    await vi.waitFor(() => expect(client.getSnapshot().sync.status).toBe("disconnected"));

    await expect(client.pairDesktop?.("ABCD2345")).rejects.toThrow(/只读/);
    expect(service.pairings).toEqual(["ABCD2345"]);
  } finally {
    unsubscribe();
    connection.stop();
  }
});

it("a migrated cache stays read-only when its pairing credential is missing", async () => {
  const { local } = installRuntime();
  const service = await startTestService(undefined, await encryptedEnvelope("123456", [ENTRY]));
  const first = await pairedClient(service.url);
  try {
    await vi.waitFor(() => expect(first.client.getSnapshot().hasVault).toBe(true));
    await expect(first.client.unlockWithPin("123456")).resolves.toEqual({ ok: true });
  } finally {
    first.unsubscribe();
    first.connection.stop();
  }
  await chrome.storage.local.remove("stay-key.desktop-credential");
  expect(local()["stay-key.desktop-credential"]).toBeUndefined();

  vi.resetModules();
  const restarted = await connectClient(service.url);
  try {
    await vi.waitFor(() =>
      expect(restarted.client.getSnapshot().sync).toMatchObject({
        status: "unpaired",
        readOnly: true,
      }),
    );
    if (restarted.client.getSnapshot().sessionId === undefined) {
      await expect(restarted.client.unlockWithPin("123456")).resolves.toEqual({ ok: true });
    }
    await expect(
      restarted.client.saveEntries([ENTRY], restarted.client.getSnapshot().sessionId ?? ""),
    ).rejects.toThrow(/只读/);
  } finally {
    restarted.unsubscribe();
    restarted.connection.stop();
  }
});

it("a migrated cache stays read-only when its migration record is missing", async () => {
  installRuntime();
  const service = await startTestService(undefined, await encryptedEnvelope("123456", [ENTRY]));
  const first = await pairedClient(service.url);
  try {
    await vi.waitFor(() => expect(first.client.getSnapshot().hasVault).toBe(true));
  } finally {
    first.unsubscribe();
    first.connection.stop();
  }
  await chrome.storage.local.remove("stay-key.desktop-credential");
  await chrome.storage.local.remove("stay-key.desktop-migration");

  vi.resetModules();
  const restarted = await connectClient(service.url);
  try {
    await vi.waitFor(() =>
      expect(restarted.client.getSnapshot().sync).toMatchObject({
        status: "unpaired",
        readOnly: true,
      }),
    );
    if (restarted.client.getSnapshot().sessionId === undefined) {
      await expect(restarted.client.unlockWithPin("123456")).resolves.toEqual({ ok: true });
    }
    await expect(
      restarted.client.saveEntries([ENTRY], restarted.client.getSnapshot().sessionId ?? ""),
    ).rejects.toThrow(/只读/);
  } finally {
    restarted.unsubscribe();
    restarted.connection.stop();
  }
});

it("finishes reset cleanup before restoring a worker with a stale vault", async () => {
  const { local } = installRuntime();
  await createLocalVault({
    pin: "123456",
    recoveryQuestion: "First pet",
    recoveryAnswer: "Mochi the cat",
  });
  local()["stay-key.desktop-migration"] = { status: "completed", source: "desktop" };
  local()["stay-key.vault-before-migration"] = local()["stay-key.vault"];
  local()["stay-key.vault-reset"] = { syncRevision: 2, authRevision: 2 };

  const restarted = await connectClient("http://127.0.0.1:1");
  try {
    await vi.waitFor(() => expect(restarted.client.getSnapshot().hasVault).toBe(false));
    expect(local()).not.toHaveProperty("stay-key.vault");
    expect(local()).not.toHaveProperty("stay-key.sync-cache");
    expect(local()).not.toHaveProperty("stay-key.vault-before-migration");
    expect(local()).not.toHaveProperty("stay-key.vault-reset");
  } finally {
    restarted.unsubscribe();
    restarted.connection.stop();
  }
});

it("backs up the local vault before adopting a replacement after a declined migration reset", async () => {
  const { local } = installRuntime();
  const legacy = await createLocalVault({
    pin: "123456",
    recoveryQuestion: "First pet",
    recoveryAnswer: "Mochi the cat",
  });
  local()["stay-key.desktop-migration"] = { status: "failed", reason: "declined" };
  local()["stay-key.desktop-credential"] = {
    clientId: "client-1",
    clientName: "Chrome 扩展",
    token: "token-1",
    pairedAt: 1_000,
  };
  const replacement = await encryptedEnvelope("654321", [ENTRY], 2);
  const service = await startTestService(undefined, replacement);
  const restarted = await connectClient(service.url);
  try {
    await vi.waitFor(() => expect(local()["stay-key.vault"]).toEqual(replacement.vault));
    expect(local()["stay-key.vault-before-migration"]).toEqual(legacy.vault);
  } finally {
    restarted.unsubscribe();
    restarted.connection.stop();
  }
});

it("does not adopt the Desktop vault after a cancelled migration", async () => {
  const { local } = installRuntime();
  const legacy = await createLocalVault({
    pin: "123456",
    recoveryQuestion: "First pet",
    recoveryAnswer: "Mochi the cat",
  });
  local()["stay-key.desktop-migration"] = { status: "failed", reason: "cancelled" };
  local()["stay-key.desktop-credential"] = {
    clientId: "client-1",
    clientName: "Chrome 扩展",
    token: "token-1",
    pairedAt: 1_000,
  };
  const replacement = await encryptedEnvelope("654321", [ENTRY], 2);
  const service = await startTestService(undefined, replacement);
  const restarted = await connectClient(service.url);
  try {
    await vi.waitFor(() => expect(restarted.client.getSnapshot().sync.status).toBe("connected"));
    await vi.waitFor(() => expect(local()["stay-key.sync-cache"]).toBeDefined());
    expect(local()["stay-key.vault"]).toEqual(legacy.vault);
    expect(local()["stay-key.vault-before-migration"]).toBeUndefined();
    expect(local()["stay-key.desktop-migration"]).toEqual({
      status: "failed",
      reason: "cancelled",
    });
  } finally {
    restarted.unsubscribe();
    restarted.connection.stop();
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
  local()["stay-key.vault-before-migration"] = local()["stay-key.vault"];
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
    expect(local()["stay-key.vault-before-migration"]).toBeDefined();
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
  await createLocalVault({
    pin: "123456",
    recoveryQuestion: "First pet",
    recoveryAnswer: "Mochi the cat",
  });
  const service = await startTestService(undefined, await encryptedEnvelope("654321", [ENTRY]));
  const { client, connection, unsubscribe } = await pairedClient(service.url);
  try {
    await vi.waitFor(() => expect(client.getSnapshot().sync.cachedAt).toBeTypeOf("number"));
    expect(client.getSnapshot().migration?.status).toBe("pending");
    expect(client.getSnapshot().sync.readOnly).toBe(true);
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

it("clears a revoked Desktop-owned vault when migration metadata and cache are missing", async () => {
  const { local } = installRuntime();
  const service = await startTestService(undefined, await encryptedEnvelope("123456", [ENTRY]));
  const first = await pairedClient(service.url);
  try {
    await vi.waitFor(() => expect(first.client.getSnapshot().sync.cachedAt).toBeTypeOf("number"));
  } finally {
    first.unsubscribe();
    first.connection.stop();
  }
  expect(local()["stay-key.desktop-owned-vault"]).toBe(true);
  await chrome.storage.local.remove("stay-key.desktop-migration");
  await chrome.storage.local.remove("stay-key.sync-cache");

  service.revokePairing();
  vi.resetModules();
  const reconnecting = await connectClient(service.url);
  try {
    await vi.waitFor(() =>
      expect(reconnecting.client.getSnapshot()).toMatchObject({
        hasVault: false,
        unlocked: false,
        sync: { status: "unpaired" },
      }),
    );
    expect(local()).not.toHaveProperty("stay-key.vault");
    expect(local()).not.toHaveProperty("stay-key.sync-cache");
    expect(local()).not.toHaveProperty("stay-key.desktop-credential");
  } finally {
    reconnecting.unsubscribe();
    reconnecting.connection.stop();
  }
});

it("invalidates a stale session when migration metadata is missing", async () => {
  installRuntime();
  const service = await startTestService(undefined, await encryptedEnvelope("123456", [ENTRY]));
  const first = await pairedClient(service.url);
  try {
    await vi.waitFor(() => expect(first.client.getSnapshot().sync.cachedAt).toBeTypeOf("number"));
    await expect(first.client.unlockWithPin("123456")).resolves.toEqual({ ok: true });
  } finally {
    first.unsubscribe();
    first.connection.stop();
  }
  await chrome.storage.local.remove("stay-key.desktop-migration");
  await chrome.storage.local.set({ "stay-key.required-auth-revision": 2 });

  vi.resetModules();
  const restarted = await connectClient(service.url);
  try {
    await vi.waitFor(() => expect(restarted.client.getSnapshot().unlocked).toBe(false));
    await expect(restarted.client.unlockWithPin("123456")).resolves.toEqual({
      ok: false,
      reason: "stale-session",
    });
  } finally {
    restarted.unsubscribe();
    restarted.connection.stop();
  }
});

it("does not treat an ordinary update that removes every entry as a vault reset", async () => {
  const runtime = installRuntime();
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, envelope);
  const { client, connection, unsubscribe } = await pairedClient(service.url);
  try {
    await vi.waitFor(() => expect(client.getSnapshot().hasVault).toBe(true));
    await expect(client.unlockWithPin("123456")).resolves.toEqual({ ok: true });

    service.setEnvelope(await remoteUpdate(envelope, "123456", [], 2));

    await vi.waitFor(() => expect(client.getSnapshot().entries).toEqual([]));
    expect(client.getSnapshot()).toMatchObject({ hasVault: true, unlocked: true });
    expect(runtime.local()["stay-key.vault"]).toBeDefined();
    expect(runtime.local()["stay-key.sync-cache"]).toBeDefined();
  } finally {
    unsubscribe();
    connection.stop();
  }
});

it("clears the cached vault and unlocked session when Desktop resets the vault online", async () => {
  const runtime = installRuntime();
  const service = await startTestService(undefined, await encryptedEnvelope("123456", [ENTRY]));
  const { client, connection, unsubscribe } = await pairedClient(service.url);
  try {
    await vi.waitFor(() => expect(client.getSnapshot().hasVault).toBe(true));
    await expect(client.unlockWithPin("123456")).resolves.toEqual({ ok: true });

    service.resetVault();

    await vi.waitFor(() =>
      expect(client.getSnapshot()).toMatchObject({
        hasVault: false,
        unlocked: false,
        entries: [],
      }),
    );
    expect(runtime.local()).not.toHaveProperty("stay-key.vault");
    expect(runtime.local()).not.toHaveProperty("stay-key.sync-cache");
    expect(runtime.local()).not.toHaveProperty("stay-key.desktop-migration");
    expect(runtime.session()).not.toHaveProperty("stay-key.unlocked-session");

    await client.hydrate();
    expect(client.getSnapshot()).toMatchObject({ hasVault: false, unlocked: false, entries: [] });
  } finally {
    unsubscribe();
    connection.stop();
  }
});

it("reports an explicit protocol incompatibility instead of ignoring a mismatched event", async () => {
  installRuntime();
  const service = await startTestService(undefined, await encryptedEnvelope("123456", [ENTRY]));
  const { client, connection, unsubscribe } = await pairedClient(service.url);
  try {
    await vi.waitFor(() => expect(client.getSnapshot().hasVault).toBe(true));

    service.sendEvent({
      protocolVersion: SYNC_PROTOCOL_VERSION + 1,
      type: "ready",
      syncRevision: 1,
      authRevision: 1,
    });

    await vi.waitFor(() =>
      expect(client.getSnapshot().sync).toMatchObject({
        status: "disconnected",
        readOnly: true,
        incompatible: true,
      }),
    );
    expect(client.getSnapshot().hasVault).toBe(true);
  } finally {
    unsubscribe();
    connection.stop();
  }
});

it("does not restore a vault from a PUT response that arrives after reset", async () => {
  const runtime = installRuntime();
  const request = fetch;
  let responseReceived = () => {};
  const received = new Promise<void>((resolve) => {
    responseReceived = resolve;
  });
  let releaseResponse = () => {};
  const blocked = new Promise<void>((resolve) => {
    releaseResponse = resolve;
  });
  let blockUploads = false;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await request(input, init);
    if (blockUploads && init?.method === "PUT") {
      responseReceived();
      await blocked;
    }
    return response;
  });

  const service = await startTestService(undefined, await encryptedEnvelope("123456", [ENTRY]));
  const { client, connection, unsubscribe } = await pairedClient(service.url);
  try {
    await vi.waitFor(() => expect(client.getSnapshot().hasVault).toBe(true));
    await expect(client.unlockWithPin("123456")).resolves.toEqual({ ok: true });
    const sessionId = client.getSnapshot().sessionId;
    if (sessionId === undefined) {
      throw new Error("expected an unlocked session");
    }
    blockUploads = true;

    const saving = client.saveEntries([ENTRY, { ...ENTRY, id: "entry-2" }], sessionId);
    const rejected = expect(saving).rejects.toThrow(/Desktop 不可用/);
    await received;
    service.resetVault();
    await vi.waitFor(() => expect(client.getSnapshot().hasVault).toBe(false));

    releaseResponse();
    await rejected;

    expect(client.getSnapshot()).toMatchObject({ hasVault: false, unlocked: false, entries: [] });
    expect(runtime.local()).not.toHaveProperty("stay-key.vault");
    expect(runtime.local()).not.toHaveProperty("stay-key.sync-cache");
    expect(runtime.session()).not.toHaveProperty("stay-key.unlocked-session");
  } finally {
    releaseResponse();
    unsubscribe();
    connection.stop();
  }
});

it("ignores a delayed empty response after a newer vault has been applied", async () => {
  installRuntime();
  const request = fetch;
  let delayFirstRead = false;
  let responseReceived = () => {};
  const received = new Promise<void>((resolve) => {
    responseReceived = resolve;
  });
  let releaseResponse = () => {};
  const blocked = new Promise<void>((resolve) => {
    releaseResponse = resolve;
  });
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (delayFirstRead && String(input).endsWith("/v1/envelope")) {
      delayFirstRead = false;
      const response = new Response(null, { status: 204 });
      responseReceived();
      await blocked;
      return response;
    }
    return request(input, init);
  });

  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, envelope);
  const { client, connection, unsubscribe } = await pairedClient(service.url);
  try {
    await vi.waitFor(() => expect(client.getSnapshot().hasVault).toBe(true));
    await expect(client.unlockWithPin("123456")).resolves.toEqual({ ok: true });

    delayFirstRead = true;
    const refresh = client.refreshSync?.();
    await received;
    service.setEnvelope(
      await remoteUpdate(envelope, "123456", [ENTRY, { ...ENTRY, id: "entry-2" }], 2),
    );
    await vi.waitFor(() =>
      expect(client.getSnapshot().entries).toEqual([ENTRY, { ...ENTRY, id: "entry-2" }]),
    );

    releaseResponse();
    await refresh;

    expect(client.getSnapshot()).toMatchObject({
      hasVault: true,
      unlocked: true,
      entries: [ENTRY, { ...ENTRY, id: "entry-2" }],
    });
  } finally {
    releaseResponse();
    unsubscribe();
    connection.stop();
  }
});

it("clears an offline cache after reconnecting to a reset Desktop and after worker restart", async () => {
  const runtime = installRuntime();
  const service = await startTestService(undefined, await encryptedEnvelope("123456", [ENTRY]));
  const first = await pairedClient(service.url);
  try {
    await vi.waitFor(() => expect(first.client.getSnapshot().hasVault).toBe(true));
    await expect(first.client.unlockWithPin("123456")).resolves.toEqual({ ok: true });
    service.dropConnections();
    await vi.waitFor(() => expect(first.client.getSnapshot().sync.status).toBe("disconnected"));
    service.resetVault();

    await first.client.refreshSync?.();
    await vi.waitFor(() =>
      expect(first.client.getSnapshot()).toMatchObject({
        hasVault: false,
        unlocked: false,
        entries: [],
      }),
    );
    expect(runtime.local()).not.toHaveProperty("stay-key.vault");
    expect(runtime.local()).not.toHaveProperty("stay-key.sync-cache");
    expect(runtime.session()).not.toHaveProperty("stay-key.unlocked-session");
  } finally {
    first.unsubscribe();
    first.connection.stop();
  }

  vi.resetModules();
  const restarted = await connectClient(service.url);
  try {
    await vi.waitFor(() =>
      expect(restarted.client.getSnapshot()).toMatchObject({
        hasVault: false,
        unlocked: false,
        entries: [],
      }),
    );
    await restarted.client.hydrate();
    expect(restarted.client.getSnapshot()).toMatchObject({ hasVault: false, unlocked: false });
  } finally {
    restarted.unsubscribe();
    restarted.connection.stop();
  }
});

it("does not automatically resubmit a pending migration after a vault reset", async () => {
  const runtime = installRuntime();
  await createLocalVault({
    pin: "123456",
    recoveryQuestion: "First pet",
    recoveryAnswer: "Mochi the cat",
  });
  const service = await startTestService(undefined, await encryptedEnvelope("654321", [ENTRY]));
  const first = await pairedClient(service.url);
  try {
    await vi.waitFor(() => expect(service.migrations).toHaveLength(1));
    expect(first.client.getSnapshot().migration?.status).toBe("pending");

    service.resetVault();

    await vi.waitFor(() =>
      expect(runtime.local()["stay-key.desktop-migration"]).toMatchObject({
        status: "failed",
        reason: "declined",
      }),
    );
    await vi.waitFor(() =>
      expect(first.client.getSnapshot().migration).toMatchObject({
        status: "failed",
        reason: "declined",
      }),
    );
    expect(first.client.getSnapshot()).toMatchObject({ hasVault: true, unlocked: false });
  } finally {
    first.unsubscribe();
    first.connection.stop();
  }

  vi.resetModules();
  const restarted = await connectClient(service.url);
  try {
    await vi.waitFor(() => expect(restarted.client.getSnapshot().sync.status).toBe("connected"));
    await vi.waitFor(() =>
      expect(restarted.client.getSnapshot().migration).toMatchObject({
        status: "failed",
        reason: "declined",
      }),
    );
    expect(service.migrations).toHaveLength(1);
  } finally {
    restarted.unsubscribe();
    restarted.connection.stop();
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
  await createLocalVault({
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
