import { once } from "node:events";

import { createVaultService, resetPinVault, updateRecoveryVault } from "@stay-key/core";
import { SYNC_SERVICE_PATHS } from "@stay-key/protocol";
import { afterEach, expect, it, vi } from "vitest";
import { WebSocket } from "ws";

import { chromeVaultStorage } from "../src/shared/vault/vault-storage";
import { connectClient, createLocalVault, installRuntime, pairedClient } from "./chrome-runtime";
import {
  encryptedEnvelope,
  remoteUpdate,
  startTestService,
  stopTestServices,
} from "./desktop-service-harness";

import type { VaultEntry } from "@stay-key/core";
import type { SyncEnvelope } from "@stay-key/protocol";

const ENTRY: VaultEntry = {
  id: "entry-1",
  host: "example.com",
  username: "alice",
  password: "secret",
  tags: ["工作"],
  updatedAt: "2026-11-30T00:00:00.000Z",
};

const REMOTE_ENTRY: VaultEntry = {
  id: "entry-2",
  host: "remote.example",
  username: "bob",
  password: "remote-secret",
  tags: [],
  updatedAt: "2026-11-30T01:00:00.000Z",
};

afterEach(async () => {
  vi.unstubAllGlobals();
  await stopTestServices();
});

function observerSocket(serviceUrl: string): WebSocket {
  const url = new URL(SYNC_SERVICE_PATHS.events.slice(1), `${serviceUrl}/`);
  url.protocol = "ws:";
  url.search = new URLSearchParams({ token: "token-1" }).toString();
  return new WebSocket(url.href);
}

function nextEvent(socket: WebSocket): Promise<unknown> {
  return new Promise((resolve, reject) => {
    socket.once("message", (data) => resolve(JSON.parse(data.toString())));
    socket.once("error", reject);
  });
}

async function syncedClient(serviceUrl: string) {
  const paired = await pairedClient(serviceUrl);
  await vi.waitFor(() => expect(paired.client.getSnapshot().sync.status).toBe("connected"));
  await vi.waitFor(() => expect(paired.client.getSnapshot().hasVault).toBe(true));
  return paired;
}

async function unlockedClient(serviceUrl: string) {
  const paired = await syncedClient(serviceUrl);
  await expect(paired.client.unlockWithPin("123456")).resolves.toEqual({ ok: true });
  const sessionId = paired.client.getSnapshot().sessionId;
  if (sessionId === undefined) {
    throw new Error("expected an unlocked session");
  }
  return { ...paired, sessionId };
}

async function openSnapshot(envelope: SyncEnvelope) {
  const reader = createVaultService({
    read: async () => envelope.vault,
    async write() {},
    async clear() {},
  });
  const unlocked = await reader.unlockWithPin("123456");
  if (!unlocked.ok) {
    throw new Error("expected the original PIN to unlock");
  }
  return unlocked;
}

it("连接状态下保存条目会提交到 Desktop 并更新会话与缓存", async () => {
  installRuntime();
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, envelope);
  const { client, connection, unsubscribe, sessionId } = await unlockedClient(service.url);
  try {
    const observer = observerSocket(service.url);
    const ready = nextEvent(observer);
    await once(observer, "open");
    await ready;

    const updated = nextEvent(observer);
    await expect(client.saveEntries([ENTRY, REMOTE_ENTRY], sessionId)).resolves.toBe(true);
    expect(await updated).toEqual({
      protocolVersion: 3,
      type: "envelope-updated",
      syncRevision: 2,
      authRevision: 1,
    });
    expect(service.submissions).toHaveLength(1);
    expect(service.submissions[0]?.syncRevision).toBe(1);
    expect(client.getSnapshot().entries).toEqual([ENTRY, REMOTE_ENTRY]);
    expect(connection.getState().syncRevision).toBe(2);
    expect(service.currentEnvelope()?.syncRevision).toBe(2);
    observer.close();
  } finally {
    unsubscribe();
    connection.stop();
  }
});

it("上传卡住时仍能立即锁定并清除解锁会话", async () => {
  installRuntime();
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, envelope);
  const originalFetch = fetch;
  let releaseUpload = () => {};
  const uploadBlocked = new Promise<void>((resolve) => {
    releaseUpload = resolve;
  });
  let markUploadStarted = () => {};
  const uploadStarted = new Promise<void>((resolve) => {
    markUploadStarted = resolve;
  });
  let blockUploads = false;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (
      blockUploads &&
      init?.method === "PUT" &&
      String(input).endsWith(SYNC_SERVICE_PATHS.envelope)
    ) {
      markUploadStarted();
      await uploadBlocked;
    }
    return originalFetch(input, init);
  });
  const { client, connection, unsubscribe, sessionId } = await unlockedClient(service.url);
  blockUploads = true;
  try {
    const saving = client.saveEntries([ENTRY, REMOTE_ENTRY], sessionId).catch(() => false);
    await uploadStarted;
    await client.lock();

    expect(client.getSnapshot().unlocked).toBe(false);
    expect(client.getSnapshot().entries).toEqual([]);
    releaseUpload();
    await saving;
  } finally {
    releaseUpload();
    unsubscribe();
    connection.stop();
  }
});

it("在线 PIN 失败计数与冷却会同步到 Desktop 权威保险库", async () => {
  installRuntime();
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, envelope);
  const { client, connection, unsubscribe } = await syncedClient(service.url);
  try {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await expect(client.unlockWithPin("000000")).resolves.toMatchObject({
        ok: false,
        reason: "wrong-secret",
      });
    }
    await expect(client.unlockWithPin("000000")).resolves.toMatchObject({
      ok: false,
      reason: "cooldown",
    });
    await vi.waitFor(() =>
      expect(service.currentEnvelope()?.vault).toMatchObject({
        masterFailCount: 5,
        masterCooldownUntil: expect.any(Number),
      }),
    );
    expect(service.submissions).toHaveLength(5);
  } finally {
    unsubscribe();
    connection.stop();
  }
});

it("解锁计数冲突会合并最新权威失败次数而不是覆盖", async () => {
  installRuntime();
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, envelope);
  const { client, connection, unsubscribe } = await syncedClient(service.url);
  try {
    service.setEnvelope(
      {
        ...envelope,
        syncRevision: 2,
        vault: { ...envelope.vault, masterFailCount: 2 },
      },
      { broadcast: false },
    );

    await expect(client.unlockWithPin("000000")).resolves.toMatchObject({
      ok: false,
      reason: "wrong-secret",
    });
    await vi.waitFor(() => expect(service.currentEnvelope()?.vault.masterFailCount).toBe(3));
    expect(service.currentEnvelope()?.syncRevision).toBe(3);
    expect(service.submissions).toHaveLength(1);
    expect(service.submissions[0]?.syncRevision).toBe(2);
  } finally {
    unsubscribe();
    connection.stop();
  }
});

it("远端快照覆盖失败写入后仍保留本次失败计数", async () => {
  const { local } = installRuntime();
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, envelope);
  const { client, connection, unsubscribe } = await syncedClient(service.url);
  const { chromeVaultSession } = await import("../src/shared/session/session-persistence");
  const hydrate = chromeVaultSession.hydrate;
  const remote = await remoteUpdate(envelope, "123456", [REMOTE_ENTRY], 2);
  let injected = false;
  const hydrateSpy = vi.spyOn(chromeVaultSession, "hydrate").mockImplementation(async () => {
    if (!injected) {
      injected = true;
      service.setEnvelope(remote);
      await vi.waitFor(() =>
        expect(local()["stay-key.sync-cache"]).toMatchObject({ envelope: { syncRevision: 2 } }),
      );
    }
    return hydrate();
  });
  try {
    await expect(client.unlockWithPin("000000")).resolves.toMatchObject({
      ok: false,
      reason: "wrong-secret",
    });
    await vi.waitFor(() => expect(service.currentEnvelope()?.vault.masterFailCount).toBe(1));
    expect(service.currentEnvelope()?.syncRevision).toBe(3);
    expect(service.currentEnvelope()?.vault.payload).toEqual(remote.vault.payload);
  } finally {
    hydrateSpy.mockRestore();
    unsubscribe();
    connection.stop();
  }
});

it("离线失败计数会在重连时与最新权威快照合并", async () => {
  installRuntime();
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, envelope);
  const { client, connection, unsubscribe } = await syncedClient(service.url);
  try {
    service.dropConnections();
    await vi.waitFor(() => expect(client.getSnapshot().sync.status).toBe("disconnected"));
    await expect(client.unlockWithPin("000000")).resolves.toMatchObject({
      ok: false,
      reason: "wrong-secret",
    });

    service.setEnvelope(
      {
        ...envelope,
        syncRevision: 2,
        vault: { ...envelope.vault, masterFailCount: 2 },
      },
      { broadcast: false },
    );
    await client.refreshSync?.();

    await vi.waitFor(() => expect(service.currentEnvelope()?.vault.masterFailCount).toBe(3));
    expect(service.currentEnvelope()?.syncRevision).toBe(3);
    await vi.waitFor(() => expect(connection.getState().syncRevision).toBe(3));
  } finally {
    unsubscribe();
    connection.stop();
  }
});

it("连接状态尚未更新时，提交失败仍保留解锁会话和离线计数", async () => {
  const { local } = installRuntime();
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, envelope);
  const originalFetch = fetch;
  let failSubmissions = false;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (failSubmissions && init?.method === "PUT") {
      throw new Error("Desktop unavailable");
    }
    return originalFetch(input, init);
  });
  const { client, connection, unsubscribe } = await syncedClient(service.url);
  try {
    failSubmissions = true;

    await expect(client.unlockWithPin("123456")).resolves.toEqual({ ok: true });

    expect(client.getSnapshot().unlocked).toBe(true);
    await vi.waitFor(() =>
      expect(local()["stay-key.pending-unlock-counters"] ?? []).toHaveLength(1),
    );
  } finally {
    failSubmissions = false;
    unsubscribe();
    connection.stop();
  }
});

it("离线成功解锁会在重连时重置权威失败计数", async () => {
  installRuntime();
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, {
    ...envelope,
    vault: { ...envelope.vault, masterFailCount: 3 },
  });
  const { client, connection, unsubscribe } = await syncedClient(service.url);
  try {
    service.dropConnections();
    await vi.waitFor(() => expect(client.getSnapshot().sync.status).toBe("disconnected"));

    await expect(client.unlockWithPin("123456")).resolves.toEqual({ ok: true });
    await client.refreshSync?.();

    await vi.waitFor(() => expect(service.currentEnvelope()?.vault.masterFailCount).toBe(0));
    expect(service.currentEnvelope()?.syncRevision).toBe(2);
  } finally {
    unsubscribe();
    connection.stop();
  }
});

it("重连会排空多个离线计数操作以及最终重置", async () => {
  const { local } = installRuntime();
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, envelope);
  const { client, connection, unsubscribe } = await syncedClient(service.url);
  try {
    service.dropConnections();
    await vi.waitFor(() => expect(client.getSnapshot().sync.status).toBe("disconnected"));
    await expect(client.unlockWithPin("000000")).resolves.toMatchObject({ ok: false });
    await expect(client.unlockWithPin("000000")).resolves.toMatchObject({ ok: false });
    await expect(client.unlockWithPin("123456")).resolves.toEqual({ ok: true });

    await client.refreshSync?.();

    await vi.waitFor(() => expect(service.currentEnvelope()?.vault.masterFailCount).toBe(0));
    await vi.waitFor(() =>
      expect(local()["stay-key.pending-unlock-counters"] ?? []).toHaveLength(0),
    );
    expect(service.submissions.map((submission) => submission.vault.masterFailCount)).toEqual([
      1, 2, 0,
    ]);
  } finally {
    unsubscribe();
    connection.stop();
  }
});

it("较新 Desktop 失败不会被旧离线成功解锁清除", async () => {
  installRuntime();
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, envelope);
  const { client, connection, unsubscribe } = await syncedClient(service.url);
  try {
    service.dropConnections();
    await vi.waitFor(() => expect(client.getSnapshot().sync.status).toBe("disconnected"));
    service.setEnvelope(
      {
        ...envelope,
        syncRevision: 2,
        vault: { ...envelope.vault, masterFailCount: 3 },
      },
      { broadcast: false },
    );

    await expect(client.unlockWithPin("123456")).resolves.toEqual({ ok: true });
    await client.refreshSync?.();

    await vi.waitFor(() => expect(connection.getState().syncRevision).toBe(2));
    expect(service.currentEnvelope()?.vault.masterFailCount).toBe(3);
    expect(service.submissions).toHaveLength(0);
  } finally {
    unsubscribe();
    connection.stop();
  }
});

it("较新 Desktop 成功不会重新加回旧离线失败", async () => {
  installRuntime();
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, envelope);
  const { client, connection, unsubscribe } = await syncedClient(service.url);
  try {
    service.dropConnections();
    await vi.waitFor(() => expect(client.getSnapshot().sync.status).toBe("disconnected"));
    service.setEnvelope({ ...envelope, syncRevision: 2 }, { broadcast: false });

    await expect(client.unlockWithPin("000000")).resolves.toMatchObject({
      ok: false,
      reason: "wrong-secret",
    });
    await client.refreshSync?.();

    await vi.waitFor(() => expect(connection.getState().syncRevision).toBe(2));
    expect(service.currentEnvelope()?.vault.masterFailCount).toBe(0);
    expect(service.submissions).toHaveLength(0);
  } finally {
    unsubscribe();
    connection.stop();
  }
});

it("无关 Desktop 更新不会丢弃离线失败计数", async () => {
  installRuntime();
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, envelope);
  const { client, connection, unsubscribe } = await syncedClient(service.url);
  try {
    service.dropConnections();
    await vi.waitFor(() => expect(client.getSnapshot().sync.status).toBe("disconnected"));
    service.setEnvelope(await remoteUpdate(envelope, "123456", [REMOTE_ENTRY], 2), {
      broadcast: false,
    });

    await expect(client.unlockWithPin("000000")).resolves.toMatchObject({
      ok: false,
      reason: "wrong-secret",
    });
    await client.refreshSync?.();

    await vi.waitFor(() => expect(service.currentEnvelope()?.vault.masterFailCount).toBe(1));
    expect(service.currentEnvelope()?.syncRevision).toBe(3);
    expect(service.submissions).toHaveLength(1);
  } finally {
    unsubscribe();
    connection.stop();
  }
});

it("多个过期离线计数会在较新 Desktop 成功后全部排空", async () => {
  const { local } = installRuntime();
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, envelope);
  const { client, connection, unsubscribe } = await syncedClient(service.url);
  try {
    service.dropConnections();
    await vi.waitFor(() => expect(client.getSnapshot().sync.status).toBe("disconnected"));
    await expect(client.unlockWithPin("000000")).resolves.toMatchObject({ ok: false });
    await expect(client.unlockWithPin("000000")).resolves.toMatchObject({ ok: false });
    service.setEnvelope({ ...envelope, syncRevision: 2 }, { broadcast: false });

    await client.refreshSync?.();

    await vi.waitFor(() =>
      expect(local()["stay-key.pending-unlock-counters"] ?? []).toHaveLength(0),
    );
    expect(service.currentEnvelope()?.vault.masterFailCount).toBe(0);
  } finally {
    unsubscribe();
    connection.stop();
  }
});

it("远端更换 PIN 时保留无关的离线恢复失败计数", async () => {
  const { local } = installRuntime();
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, envelope);
  const { client, connection, unsubscribe } = await syncedClient(service.url);
  try {
    service.dropConnections();
    await vi.waitFor(() => expect(client.getSnapshot().sync.status).toBe("disconnected"));
    await expect(client.unlockWithRecoveryAnswer("wrong-answer")).resolves.toMatchObject({
      ok: false,
      reason: "wrong-secret",
    });

    const { dek } = await openSnapshot(envelope);
    const vault = await resetPinVault({ dek, vault: envelope.vault, pin: "654321" });
    service.setEnvelope(
      { ...envelope, syncRevision: 2, authRevision: 2, vault },
      { broadcast: false },
    );
    await client.refreshSync?.();

    await vi.waitFor(() => expect(service.currentEnvelope()?.vault.recoveryFailCount).toBe(1));
    await vi.waitFor(() =>
      expect(local()["stay-key.pending-unlock-counters"] ?? []).toHaveLength(0),
    );
  } finally {
    unsubscribe();
    connection.stop();
  }
});

it("离线计数协调成功后仍应用远端认证修订并锁定会话", async () => {
  installRuntime();
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, envelope);
  const { client, connection, unsubscribe } = await unlockedClient(service.url);
  try {
    service.dropConnections();
    await vi.waitFor(() => expect(client.getSnapshot().sync.status).toBe("disconnected"));
    await expect(client.unlockWithRecoveryAnswer("wrong-answer")).resolves.toMatchObject({
      ok: false,
      reason: "wrong-secret",
    });

    const { dek } = await openSnapshot(envelope);
    const vault = await resetPinVault({ dek, vault: envelope.vault, pin: "654321" });
    service.setEnvelope(
      { ...envelope, syncRevision: 2, authRevision: 2, vault },
      { broadcast: false },
    );
    await client.refreshSync?.();

    await vi.waitFor(() => expect(client.getSnapshot().unlocked).toBe(false));
    expect(service.currentEnvelope()?.vault.recoveryFailCount).toBe(1);
    expect(service.currentEnvelope()?.syncRevision).toBe(3);
  } finally {
    unsubscribe();
    connection.stop();
  }
});

it("快照协调完成前的成功解锁不会插到旧离线计数之前", async () => {
  const { local } = installRuntime();
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, envelope);
  const originalFetch = fetch;
  let releaseGet = () => {};
  let markGetStarted = () => {};
  const getBlocked = new Promise<void>((resolve) => {
    releaseGet = resolve;
  });
  const getStarted = new Promise<void>((resolve) => {
    markGetStarted = resolve;
  });
  let blockGet = false;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (blockGet && init?.method !== "PUT" && String(input).endsWith(SYNC_SERVICE_PATHS.envelope)) {
      markGetStarted();
      await getBlocked;
    }
    return originalFetch(input, init);
  });
  const { client, connection, unsubscribe } = await syncedClient(service.url);

  try {
    service.setEnvelope(
      {
        ...envelope,
        syncRevision: 2,
        vault: { ...envelope.vault, masterFailCount: 1 },
      },
      { broadcast: false },
    );
    await client.refreshSync?.();
    await vi.waitFor(() => expect(connection.getState().syncRevision).toBe(2));

    service.dropConnections();
    await vi.waitFor(() => expect(client.getSnapshot().sync.status).toBe("disconnected"));
    await expect(client.unlockWithPin("000000")).resolves.toMatchObject({ ok: false });
    await expect(client.unlockWithPin("000000")).resolves.toMatchObject({ ok: false });

    blockGet = true;
    void connection.ensureConnected().catch(() => undefined);
    await getStarted;
    await vi.waitFor(() => expect(client.getSnapshot().sync.status).toBe("connected"));

    await expect(client.unlockWithPin("123456")).resolves.toEqual({ ok: true });
    releaseGet();

    await vi.waitFor(() => expect(service.currentEnvelope()?.vault.masterFailCount).toBe(0));
    await vi.waitFor(() =>
      expect(local()["stay-key.pending-unlock-counters"] ?? []).toHaveLength(0),
    );
    expect(service.submissions.map((submission) => submission.vault.masterFailCount)).toEqual([
      2, 3, 0,
    ]);
  } finally {
    releaseGet();
    unsubscribe();
    connection.stop();
  }
});

it("离线计数排空前拒绝普通保险库写入", async () => {
  const { local } = installRuntime();
  await createLocalVault({
    pin: "123456",
    recoveryQuestion: "First pet",
    recoveryAnswer: "Mochi the cat",
  });
  local()["stay-key.desktop-migration"] = { status: "completed", source: "desktop" };
  const { createDesktopConnection } = await import("../src/shared/sync/desktop-connection");
  const { createChromeDesktopMigration } =
    await import("../src/shared/sync/chrome-desktop-migration");
  const { registerVaultMessages } = await import("../src/background/messages");
  const { createChromeStayKeyClient } = await import("../src/shared/stay-key-client");
  const { readPersistedVault } = await import("../src/shared/vault/vault-storage");
  const { recordPendingUnlockCounters } = await import("../src/shared/sync/unlock-counters");
  const vault = await readPersistedVault();
  if (vault === undefined) {
    throw new Error("expected a local vault");
  }
  await recordPendingUnlockCounters(vault, { ...vault, masterFailCount: 1 }, 1, 1);
  const connection = createDesktopConnection({
    readCredential: async () => undefined,
    writeCredential: async () => undefined,
    clearRevokedPairing: async () => undefined,
    serviceUrl: "http://127.0.0.1:1",
  });
  vi.spyOn(connection, "getState").mockReturnValue({
    status: "connected",
    syncRevision: 1,
    authRevision: 1,
  });
  const migration = createChromeDesktopMigration("http://127.0.0.1:1");
  const unsubscribe = registerVaultMessages({ connection, migration });
  try {
    const client = createChromeStayKeyClient();
    await client.hydrate();

    await expect(client.saveEntries([ENTRY, REMOTE_ENTRY], "session-1")).rejects.toThrow(/等待/);
  } finally {
    unsubscribe();
    connection.stop();
  }
});

it("提交冲突时明确失败并刷新最新数据，重试成功", async () => {
  installRuntime();
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, envelope);
  const { client, connection, unsubscribe, sessionId } = await unlockedClient(service.url);
  try {
    service.setEnvelope(await remoteUpdate(envelope, "123456", [ENTRY, REMOTE_ENTRY], 2), {
      broadcast: false,
    });

    await expect(client.saveEntries([ENTRY], sessionId, [ENTRY])).rejects.toThrow(/其他客户端更新/);
    await vi.waitFor(() =>
      expect(client.getSnapshot().sync.conflict).toEqual({
        expectedSyncRevision: 1,
        currentSyncRevision: 2,
      }),
    );
    await vi.waitFor(() => expect(client.getSnapshot().entries).toEqual([ENTRY, REMOTE_ENTRY]));
    expect(client.getSnapshot().unlocked).toBe(true);

    await expect(client.saveEntries([ENTRY], sessionId, [ENTRY])).rejects.toThrow(
      "保险库条目已更新",
    );
    expect(service.currentEnvelope()?.syncRevision).toBe(2);
    await expect(
      client.saveEntries([REMOTE_ENTRY], sessionId, [ENTRY, REMOTE_ENTRY]),
    ).resolves.toBe(true);
    expect(service.currentEnvelope()?.syncRevision).toBe(3);
    expect(client.getSnapshot().entries).toEqual([REMOTE_ENTRY]);
    await vi.waitFor(() => expect(client.getSnapshot().sync.conflict).toBeUndefined());
  } finally {
    unsubscribe();
    connection.stop();
  }
});

it("两端同时更改 PIN 时，Extension 废弃旧会话，重启后必须用胜出的 PIN 解锁", async () => {
  installRuntime();
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, envelope);
  const { dek } = await openSnapshot(envelope);
  const vault = await resetPinVault({ dek, vault: envelope.vault, pin: "654321" });
  const { client, connection, unsubscribe, sessionId } = await unlockedClient(service.url);
  try {
    service.setEnvelope(
      { ...envelope, vault, syncRevision: 2, authRevision: 2 },
      { broadcast: false },
    );

    await expect(client.resetPin("333333")).rejects.toThrow(/其他客户端更新/);
    await vi.waitFor(() => expect(client.getSnapshot().unlocked).toBe(false));
    expect(client.getSnapshot().entries).toEqual([]);
    await expect(client.isAuthorized(sessionId)).resolves.toBe(false);
  } finally {
    unsubscribe();
    connection.stop();
  }

  vi.resetModules();
  const restarted = await connectClient(service.url);
  try {
    expect(restarted.client.getSnapshot()).toMatchObject({
      hasVault: true,
      unlocked: false,
      entries: [],
    });
    await expect(restarted.client.unlockWithPin("123456")).resolves.toMatchObject({ ok: false });
    await expect(restarted.client.unlockWithPin("654321")).resolves.toEqual({ ok: true });
    expect(restarted.client.getSnapshot().entries).toEqual([ENTRY]);
  } finally {
    restarted.unsubscribe();
    restarted.connection.stop();
  }
});

it("收到认证修订通知便锁定，等待下载时拒绝旧 PIN，锁定后仍应用快照", async () => {
  installRuntime();
  const request = fetch;
  let release = () => {};
  const download = new Promise<void>((resolve) => {
    release = resolve;
  });
  let delayDownload = false;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (delayDownload && String(input).endsWith(SYNC_SERVICE_PATHS.envelope)) {
      await download;
    }
    return request(input, init);
  });
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, envelope);
  const latest = await remoteUpdate(envelope, "123456", [REMOTE_ENTRY], 2);
  const { dek } = await openSnapshot(latest);
  const vault = await updateRecoveryVault({
    dek,
    vault: latest.vault,
    recoveryQuestion: "新的安全问题",
    recoveryAnswer: "new-answer-1",
  });
  const { client, connection, unsubscribe, sessionId } = await unlockedClient(service.url);
  try {
    delayDownload = true;
    service.setEnvelope({ ...latest, vault, authRevision: 2 });
    await vi.waitFor(() => expect(client.getSnapshot().unlocked).toBe(false));
    expect(client.getSnapshot().entries).toEqual([]);
    await expect(client.isAuthorized(sessionId)).resolves.toBe(false);
    await expect(client.unlockWithPin("123456")).resolves.toMatchObject({ ok: false });
  } finally {
    connection.stop();
    unsubscribe();
  }

  vi.resetModules();
  const restarted = await connectClient(service.url);
  try {
    await expect(restarted.client.unlockWithPin("123456")).resolves.toMatchObject({ ok: false });

    release();
    await vi.waitFor(() =>
      expect(restarted.client.getSnapshot().recoveryQuestion).toBe("新的安全问题"),
    );
    expect(restarted.client.getSnapshot().unlocked).toBe(false);
    await expect(restarted.client.unlockWithPin("123456")).resolves.toEqual({ ok: true });
    expect(restarted.client.getSnapshot().entries).toEqual([REMOTE_ENTRY]);
  } finally {
    release();
    restarted.unsubscribe();
    restarted.connection.stop();
  }
});

it("等待普通条目提交返回时，Extension 仍会处理远端认证变更", async () => {
  installRuntime();
  const request = fetch;
  let uploadStarted = () => {};
  const started = new Promise<void>((resolve) => {
    uploadStarted = resolve;
  });
  let releaseUpload = () => {};
  const upload = new Promise<void>((resolve) => {
    releaseUpload = resolve;
  });
  let blockUploads = false;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (blockUploads && init?.method === "PUT") {
      uploadStarted();
      await upload;
    }
    return request(input, init);
  });
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, envelope);
  const { dek } = await openSnapshot(envelope);
  const vault = await resetPinVault({ dek, vault: envelope.vault, pin: "654321" });
  const { client, connection, unsubscribe, sessionId } = await unlockedClient(service.url);
  blockUploads = true;

  const saving = client.saveEntries([REMOTE_ENTRY], sessionId);
  const rejected = expect(saving).rejects.toThrow(/其他客户端更新/);
  try {
    await started;
    service.setEnvelope({ ...envelope, vault, syncRevision: 2, authRevision: 2 });
    await vi.waitFor(() => expect(client.getSnapshot().unlocked).toBe(false));
    expect(client.getSnapshot().entries).toEqual([]);
    releaseUpload();
    await rejected;
    await expect(client.unlockWithPin("654321")).resolves.toEqual({ ok: true });
    expect(client.getSnapshot().entries).toEqual([ENTRY]);
  } finally {
    releaseUpload();
    unsubscribe();
    connection.stop();
  }
});

it("断线重连后自动拉取最新信封并持续应用", async () => {
  installRuntime();
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, envelope);
  const { client, connection, unsubscribe } = await unlockedClient(service.url);
  try {
    service.dropConnections();
    await vi.waitFor(() => expect(client.getSnapshot().sync.status).toBe("disconnected"));
    service.setEnvelope(await remoteUpdate(envelope, "123456", [ENTRY, REMOTE_ENTRY], 2));

    await vi.waitFor(() => expect(client.getSnapshot().sync.status).toBe("connected"), {
      timeout: 4_000,
    });
    await vi.waitFor(() => expect(client.getSnapshot().entries).toEqual([ENTRY, REMOTE_ENTRY]), {
      timeout: 4_000,
    });
    expect(client.getSnapshot().unlocked).toBe(true);
  } finally {
    unsubscribe();
    connection.stop();
  }
});

it("用户名遮罩只写本地偏好，不提交也不被远端信封覆盖", async () => {
  const runtime = installRuntime();
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, envelope);
  const { client, connection, unsubscribe } = await unlockedClient(service.url);
  try {
    await expect(client.updateSettings({ listMaskEnabled: false })).resolves.toBe(true);
    expect(service.submissions).toHaveLength(0);
    expect(runtime.local()["stay-key.preferences"]).toEqual({
      listMaskEnabled: false,
      currentSiteSegmentEnabled: true,
    });

    service.setEnvelope(await remoteUpdate(envelope, "123456", [ENTRY, REMOTE_ENTRY], 2));
    await vi.waitFor(() => expect(client.getSnapshot().entries).toEqual([ENTRY, REMOTE_ENTRY]));
    expect(client.getSnapshot().settings.listMaskEnabled).toBe(false);
    expect(service.currentEnvelope()?.vault.settings.listMaskEnabled).toBe(true);
  } finally {
    unsubscribe();
    connection.stop();
  }
});

it("共享空闲锁定时长提交到 Desktop 并随信封同步", async () => {
  installRuntime();
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, envelope);
  const { client, connection, unsubscribe } = await unlockedClient(service.url);
  try {
    await expect(
      client.updateSettings({ idleLockMs: 300_000, clipboardClearMs: 60_000 }),
    ).resolves.toBe(true);
    expect(service.submissions).toHaveLength(1);
    expect(service.currentEnvelope()?.vault.settings).toMatchObject({
      idleLockMs: 300_000,
      clipboardClearMs: 60_000,
    });
    expect(client.getSnapshot().settings).toMatchObject({
      idleLockMs: 300_000,
      clipboardClearMs: 60_000,
    });
  } finally {
    unsubscribe();
    connection.stop();
  }
});

it("更换恢复材料提交认证修订提升，其他客户端需重新解锁", async () => {
  installRuntime();
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, envelope);
  const { client, connection, unsubscribe } = await unlockedClient(service.url);
  try {
    await expect(client.updateRecoveryCredentials("新的安全问题", "new-answer-1")).resolves.toBe(
      true,
    );
    expect(service.submissions[0]?.authRevision).toBe(2);
    expect(service.currentEnvelope()?.vault.recoveryQuestion).toBe("新的安全问题");
    expect(client.getSnapshot().unlocked).toBe(true);
    expect(client.getSnapshot().recoveryQuestion).toBe("新的安全问题");

    await client.lock();
    await expect(client.unlockWithRecoveryAnswer("new-answer-1")).resolves.toEqual({ ok: true });
  } finally {
    unsubscribe();
    connection.stop();
  }
});

it("升级前的遮罩偏好从旧保险库设置继承，不被默认值覆盖", async () => {
  const runtime = installRuntime();
  await createLocalVault({
    pin: "123456",
    recoveryQuestion: "First pet",
    recoveryAnswer: "Mochi the cat",
  });
  await createVaultService(chromeVaultStorage).updateVaultSettings({ listMaskEnabled: false });
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const legacy = {
    ...envelope,
    vault: {
      ...envelope.vault,
      settings: { ...envelope.vault.settings, listMaskEnabled: false },
    },
  };
  const service = await startTestService(undefined, legacy);
  const { client, connection, unsubscribe } = await pairedClient(service.url);
  try {
    expect(client.getSnapshot().settings.listMaskEnabled).toBe(false);
    await expect(client.updateSettings({ currentSiteSegmentEnabled: false })).resolves.toBe(true);
    expect(runtime.local()["stay-key.preferences"]).toEqual({
      listMaskEnabled: false,
      currentSiteSegmentEnabled: false,
    });
    expect(service.submissions).toHaveLength(0);
  } finally {
    unsubscribe();
    connection.stop();
  }
});

it("Desktop 保险库的遮罩值不会成为 Extension 本地偏好", async () => {
  const runtime = installRuntime();
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, {
    ...envelope,
    vault: {
      ...envelope.vault,
      settings: { ...envelope.vault.settings, listMaskEnabled: false },
    },
  });
  const { client, connection, unsubscribe } = await unlockedClient(service.url);
  try {
    expect(client.getSnapshot().settings.listMaskEnabled).toBe(true);
    expect(runtime.local()["stay-key.preferences"]).toMatchObject({ listMaskEnabled: true });
  } finally {
    unsubscribe();
    connection.stop();
  }
});

it("重设 PIN 提交认证修订提升，自身会话保持解锁且新 PIN 生效", async () => {
  installRuntime();
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, envelope);
  const { client, connection, unsubscribe } = await unlockedClient(service.url);
  try {
    const observer = observerSocket(service.url);
    const ready = nextEvent(observer);
    await once(observer, "open");
    await ready;

    const updated = nextEvent(observer);
    await expect(client.resetPin("654321")).resolves.toBe(true);
    expect(await updated).toEqual({
      protocolVersion: 3,
      type: "envelope-updated",
      syncRevision: 2,
      authRevision: 2,
    });
    expect(service.submissions[0]?.authRevision).toBe(2);
    expect(client.getSnapshot().unlocked).toBe(true);
    expect(client.getSnapshot().entries).toEqual([ENTRY]);

    await client.lock();
    await expect(client.unlockWithPin("123456")).resolves.toMatchObject({ ok: false });
    await expect(client.unlockWithPin("654321")).resolves.toEqual({ ok: true });
    observer.close();
  } finally {
    unsubscribe();
    connection.stop();
  }
});
