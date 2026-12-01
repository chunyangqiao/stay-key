import { once } from "node:events";

import { SYNC_SERVICE_PATHS } from "@stay-key/protocol";
import { afterEach, expect, it, vi } from "vitest";
import { WebSocket } from "ws";

import { installRuntime, pairedClient } from "./chrome-runtime";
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
    expect(await updated).toEqual({ type: "envelope-updated", syncRevision: 2, authRevision: 1 });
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

it("提交冲突时明确失败并刷新最新数据，重试成功", async () => {
  installRuntime();
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, envelope);
  const { client, connection, unsubscribe, sessionId } = await unlockedClient(service.url);
  try {
    service.setEnvelope(await remoteUpdate(envelope, "123456", [ENTRY, REMOTE_ENTRY], 2), {
      broadcast: false,
    });

    await expect(client.saveEntries([ENTRY], sessionId)).rejects.toThrow(/其他客户端更新/);
    await vi.waitFor(() =>
      expect(client.getSnapshot().sync.conflict).toEqual({
        expectedSyncRevision: 1,
        currentSyncRevision: 2,
      }),
    );
    await vi.waitFor(() => expect(client.getSnapshot().entries).toEqual([ENTRY, REMOTE_ENTRY]));
    expect(client.getSnapshot().unlocked).toBe(true);

    await expect(client.saveEntries([REMOTE_ENTRY], sessionId)).resolves.toBe(true);
    expect(service.currentEnvelope()?.syncRevision).toBe(3);
    expect(client.getSnapshot().entries).toEqual([REMOTE_ENTRY]);
    await vi.waitFor(() => expect(client.getSnapshot().sync.conflict).toBeUndefined());
  } finally {
    unsubscribe();
    connection.stop();
  }
});

it("冲突源于远端 PIN 变更时，刷新后仍清除本地解锁会话", async () => {
  installRuntime();
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, envelope);
  const { client, connection, unsubscribe, sessionId } = await unlockedClient(service.url);
  try {
    service.setEnvelope({ ...envelope, syncRevision: 2, authRevision: 2 }, { broadcast: false });

    await expect(client.saveEntries([ENTRY], sessionId)).rejects.toThrow(/其他客户端更新/);
    await vi.waitFor(() => expect(client.getSnapshot().unlocked).toBe(false));
    expect(client.getSnapshot().hasVault).toBe(true);
    expect(client.getSnapshot().entries).toEqual([]);
  } finally {
    unsubscribe();
    connection.stop();
  }
});

it("远端认证修订提升后清除本地解锁会话", async () => {
  installRuntime();
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const service = await startTestService(undefined, envelope);
  const { client, connection, unsubscribe } = await unlockedClient(service.url);
  try {
    service.setEnvelope({ ...envelope, syncRevision: 2, authRevision: 2 });
    await vi.waitFor(() => expect(client.getSnapshot().unlocked).toBe(false));
    expect(client.getSnapshot().hasVault).toBe(true);
    expect(client.getSnapshot().entries).toEqual([]);
    await expect(client.unlockWithPin("123456")).resolves.toEqual({ ok: true });
  } finally {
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
  const envelope = await encryptedEnvelope("123456", [ENTRY]);
  const legacy = {
    ...envelope,
    vault: {
      ...envelope.vault,
      settings: { ...envelope.vault.settings, listMaskEnabled: false },
    },
  };
  const service = await startTestService(undefined, legacy);
  const { client, connection, unsubscribe } = await unlockedClient(service.url);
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
    expect(await updated).toEqual({ type: "envelope-updated", syncRevision: 2, authRevision: 2 });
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
