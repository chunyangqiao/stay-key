import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { createSerialQueue, createVaultService } from "@stay-key/core";
import { SYNC_PROTOCOL_VERSION } from "@stay-key/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { writeFileAtomic } from "@/main/atomic-file";
import { createFileClientCredentialStore } from "@/main/client-credentials";
import { createClientHost } from "@/main/client-host";
import { createFileEnvelopeStorage } from "@/main/envelope-storage";
import { createMigrationManager } from "@/main/migration";
import { createPairingManager } from "@/main/pairing";
import { createPreferencesStorage } from "@/main/preferences-storage";
import { createMemorySessionStorage } from "@/main/session-storage";
import { createSyncedVaultStorage } from "@/main/synced-vault-storage";
import { createFileVaultStorage } from "@/main/vault-storage";

import { createTestProtector, onboarding } from "./helpers";

import type { ClientHost } from "@/main/client-host";
import type { ClientEvent } from "@/shared/client-messages";

let userDataDir: string;
let vaultFile: string;
let preferencesFile: string;

beforeEach(async () => {
  userDataDir = await mkdtemp(path.join(tmpdir(), "stay-key-host-"));
  vaultFile = path.join(userDataDir, "vault.json");
  preferencesFile = path.join(userDataDir, "preferences.json");
});

afterEach(async () => {
  await rm(userDataDir, { recursive: true, force: true });
});

async function resultOf(host: ClientHost, request: unknown) {
  const response = await host.handle(request);
  if (!response.ok) {
    throw new Error(response.error);
  }
  return response.result;
}

function fakePorts(now?: () => number, file = vaultFile) {
  const opened: string[] = [];
  const copied: { value: string; clearAfterMs: number }[] = [];
  return {
    opened,
    copied,
    ports: {
      getAppInfo: () => ({
        version: "0.2.0",
        brandIconUrl: "file:///app/icon128.png",
        smallIconUrl: "file:///app/icon48.png",
        supportsCurrentSite: false,
        supportsShortcuts: false,
      }),
      openExternalUrl: async (url: string) => {
        opened.push(url);
      },
      copySecret: async (value: string, clearAfterMs: number) => {
        copied.push({ value, clearAfterMs });
      },
      selectEntryFileToOpen: async () => undefined,
      selectEntryFileToSave: async () => undefined,
      userDataDir,
      vaultStorage: createFileVaultStorage(file),
      sessionStorage: createMemorySessionStorage(),
      preferences: createPreferencesStorage(preferencesFile),
      now,
    },
  };
}

function restartedPorts(ports: ReturnType<typeof fakePorts>["ports"]) {
  return {
    ...ports,
    vaultStorage: createFileVaultStorage(vaultFile),
    sessionStorage: createMemorySessionStorage(),
    preferences: createPreferencesStorage(preferencesFile),
  };
}

it("hydrate 返回尚未创建保险库的可观察状态", async () => {
  const { ports } = fakePorts();
  const host = createClientHost(ports);

  const response = await host.handle({ type: "hydrate" });

  expect(response).toMatchObject({
    ok: true,
    state: {
      hydrated: true,
      hasVault: false,
      unlocked: false,
      entries: [],
      sync: { status: "local-only" },
      appInfo: { version: "0.2.0", smallIconUrl: "file:///app/icon48.png" },
    },
  });
});

it("只把 http/https 链接交给系统浏览器", async () => {
  const { ports, opened } = fakePorts();
  const host = createClientHost(ports);
  const issuesUrl = "https://github.com/chunyangqiao/stay-key/issues";

  await expect(host.handle({ type: "open-url", url: issuesUrl })).resolves.toMatchObject({
    ok: true,
  });
  expect(opened).toEqual([issuesUrl]);

  for (const url of [
    "file:///etc/passwd",
    "javascript:alert(1)",
    "chrome://settings",
    "http://",
    "不是链接",
  ]) {
    await expect(host.handle({ type: "open-url", url })).resolves.toMatchObject({ ok: false });
  }
  expect(opened).toEqual([issuesUrl]);
});

it("Desktop 不谎报当前站点与浏览器快捷键", async () => {
  const { ports } = fakePorts();
  const host = createClientHost(ports);

  expect(await resultOf(host, { type: "get-active-host" })).toBeUndefined();
  expect(await resultOf(host, { type: "get-action-shortcut" })).toBeUndefined();
  expect(await resultOf(host, { type: "open-shortcuts" })).toBe(false);
});

it("锁定后拒绝复制，剪贴板不被触碰", async () => {
  const { ports, copied } = fakePorts();
  const { host } = await unlockedHost(ports);
  await host.handle({ type: "lock" });

  expect(await host.handle({ type: "copy-text", value: "secret" })).toEqual({
    ok: false,
    error: "会话未解锁",
  });
  expect(copied).toEqual([]);
});

it("解锁后按保险库偏好把秘密交给剪贴板", async () => {
  const { ports, copied } = fakePorts();
  const { host } = await unlockedHost(ports);

  expect(await host.handle({ type: "copy-text", value: "s3cret" })).toMatchObject({ ok: true });
  expect(copied).toEqual([{ value: "s3cret", clearAfterMs: 30_000 }]);

  await host.handle({ type: "update-settings", partial: { clipboardClearMs: 60_000 } });
  expect(await host.handle({ type: "copy-text", value: "another" })).toMatchObject({ ok: true });
  expect(copied.at(-1)).toEqual({ value: "another", clearAfterMs: 60_000 });
});

it("拒绝畸形请求，且不触发任何宿主能力", async () => {
  const { ports, opened } = fakePorts();
  const host = createClientHost(ports);

  for (const payload of [
    { type: "unlock-pin", pin: 123456 },
    { type: "open-url" },
    { type: "save-entries", entries: [{ host: "example.com" }], sessionId: "session-1" },
    { type: "未知请求" },
    null,
    "open-url",
  ]) {
    expect(await host.handle(payload)).toEqual({ ok: false, error: "请求格式不正确" });
  }
  expect(opened).toEqual([]);
});

it("创建保险库后即解锁，重启的 Desktop 读到同一保险库但保持锁定", async () => {
  const { ports } = fakePorts();
  const host = createClientHost(ports);
  await host.handle({ type: "hydrate" });

  const created = await host.handle({ type: "create-vault", input: onboarding });

  expect(created).toMatchObject({
    ok: true,
    state: {
      hasVault: true,
      unlocked: true,
      entries: [],
      recoveryQuestion: onboarding.recoveryQuestion,
    },
  });

  const restarted = createClientHost(restartedPorts(ports));
  expect(await restarted.handle({ type: "hydrate" })).toMatchObject({
    ok: true,
    state: {
      hydrated: true,
      hasVault: true,
      unlocked: false,
      entries: [],
      recoveryQuestion: onboarding.recoveryQuestion,
    },
  });
});

it("hydrate 在读取保险库前恢复未完成的首次写入", async () => {
  const { ports } = fakePorts();
  const creator = createClientHost(ports);
  await creator.handle({ type: "create-vault", input: onboarding });
  const vault = JSON.parse(await readFile(vaultFile, "utf8"));
  await rm(vaultFile);
  const statePath = path.join(userDataDir, "sync-state.json");
  await writeFileAtomic(
    `${statePath}.transaction`,
    JSON.stringify({
      type: "write",
      envelope: {
        protocolVersion: SYNC_PROTOCOL_VERSION,
        syncRevision: 2,
        authRevision: 1,
        vault,
      },
    }),
  );
  const vaultStorage = createFileVaultStorage(vaultFile);
  const envelopes = createFileEnvelopeStorage(vaultStorage, statePath);
  const restarted = createClientHost({
    ...restartedPorts(ports),
    vaultStorage: createSyncedVaultStorage({ storage: envelopes, vaultStorage }),
    envelopes,
  });

  expect(await restarted.handle({ type: "hydrate" })).toMatchObject({
    ok: true,
    state: { hasVault: true, unlocked: false },
  });
  expect(JSON.parse(await readFile(vaultFile, "utf8"))).toEqual(vault);
});

it("hydrate 在读取旧保险库前恢复未完成的整库重置", async () => {
  const { ports } = fakePorts();
  const { host } = await unlockedHost(ports);
  await host.handle({ type: "lock" });
  const statePath = path.join(userDataDir, "sync-state.json");
  await writeFileAtomic(
    `${statePath}.transaction`,
    JSON.stringify({
      type: "reset",
      state: { syncRevision: 2, authRevision: 2, reset: true },
    }),
  );
  const vaultStorage = createFileVaultStorage(vaultFile);
  const envelopes = createFileEnvelopeStorage(vaultStorage, statePath);
  const restarted = createClientHost({
    ...restartedPorts(ports),
    vaultStorage: createSyncedVaultStorage({ storage: envelopes, vaultStorage }),
    envelopes,
  });

  expect(await restarted.handle({ type: "hydrate" })).toMatchObject({
    ok: true,
    state: { hasVault: false, unlocked: false },
  });
  await expect(readFile(vaultFile, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
});

const entry = {
  id: "entry-1",
  host: "example.com",
  username: "joe",
  password: "s3cret",
  tags: ["工作"],
  updatedAt: "2026-11-29T00:00:00.000Z",
};

async function unlockedHost(ports: ReturnType<typeof fakePorts>["ports"]) {
  const host = createClientHost(ports);
  const created = await host.handle({ type: "create-vault", input: onboarding });
  if (!created.ok) {
    throw new Error(created.error);
  }
  return { host, sessionId: created.state.sessionId ?? "" };
}

it("重启后用正确 PIN 解锁可访问已保存的条目，错误 PIN 递减剩余次数", async () => {
  const { ports } = fakePorts();
  const { host, sessionId } = await unlockedHost(ports);
  expect(await host.handle({ type: "save-entries", entries: [entry], sessionId })).toMatchObject({
    ok: true,
    result: true,
  });
  await host.handle({ type: "lock" });

  const restarted = createClientHost(restartedPorts(ports));
  await restarted.handle({ type: "hydrate" });

  expect(await restarted.handle({ type: "unlock-pin", pin: "000000" })).toMatchObject({
    ok: true,
    result: { ok: false, reason: "wrong-secret", remainingAttempts: 4 },
    state: { unlocked: false, entries: [] },
  });
  expect(await restarted.handle({ type: "unlock-pin", pin: onboarding.pin })).toMatchObject({
    ok: true,
    result: { ok: true },
    state: { unlocked: true, entries: [entry] },
  });
});

it("连续 5 次错误 PIN 后进入冷却，此时正确 PIN 也被拒绝", async () => {
  let clock = 1_000_000;
  const { ports } = fakePorts(() => clock);
  const { host } = await unlockedHost(ports);
  await host.handle({ type: "lock" });

  for (let attempt = 0; attempt < 4; attempt += 1) {
    expect(await host.handle({ type: "unlock-pin", pin: "000000" })).toMatchObject({
      ok: true,
      result: { ok: false, reason: "wrong-secret" },
    });
  }
  expect(await host.handle({ type: "unlock-pin", pin: "000000" })).toMatchObject({
    ok: true,
    result: { ok: false, reason: "cooldown", cooldownUntil: clock + 30 * 60 * 1000 },
  });

  expect(await host.handle({ type: "unlock-pin", pin: onboarding.pin })).toMatchObject({
    ok: true,
    result: { ok: false, reason: "cooldown" },
    state: { unlocked: false, entries: [] },
  });

  clock += 30 * 60 * 1000;
  expect(await host.handle({ type: "unlock-pin", pin: onboarding.pin })).toMatchObject({
    ok: true,
    result: { ok: true },
    state: { unlocked: true },
  });
});

const secondEntry = { ...entry, id: "entry-2", host: "example.org", username: "jane" };

it("恢复答案解锁后重设 PIN，全部条目保留且旧 PIN 失效", async () => {
  const { ports } = fakePorts();
  const { host, sessionId } = await unlockedHost(ports);
  await host.handle({ type: "save-entries", entries: [entry, secondEntry], sessionId });
  await host.handle({ type: "lock" });

  expect(
    await host.handle({ type: "unlock-recovery", answer: onboarding.recoveryAnswer }),
  ).toMatchObject({
    ok: true,
    result: { ok: true },
    state: { unlocked: true, entries: [entry, secondEntry] },
  });
  expect(await host.handle({ type: "reset-pin", pin: "654321" })).toMatchObject({
    ok: true,
    result: true,
    state: { unlocked: true, entries: [entry, secondEntry] },
  });
  await host.handle({ type: "lock" });

  expect(await host.handle({ type: "unlock-pin", pin: onboarding.pin })).toMatchObject({
    ok: true,
    result: { ok: false, reason: "wrong-secret" },
  });

  const restarted = createClientHost(restartedPorts(ports));
  await restarted.handle({ type: "hydrate" });
  expect(await restarted.handle({ type: "unlock-pin", pin: "654321" })).toMatchObject({
    ok: true,
    result: { ok: true },
    state: { unlocked: true, entries: [entry, secondEntry] },
  });
});

it("更换恢复问题与答案后旧答案失效，条目不受影响", async () => {
  const { ports } = fakePorts();
  const { host, sessionId } = await unlockedHost(ports);
  await host.handle({ type: "save-entries", entries: [entry], sessionId });

  expect(
    await host.handle({
      type: "update-recovery",
      question: "母亲的名字",
      answer: "A different answer",
    }),
  ).toMatchObject({ ok: true, result: true });
  await host.handle({ type: "lock" });

  expect(
    await host.handle({ type: "unlock-recovery", answer: onboarding.recoveryAnswer }),
  ).toMatchObject({ ok: true, result: { ok: false, reason: "wrong-secret" } });
  expect(
    await host.handle({ type: "unlock-recovery", answer: "A different answer" }),
  ).toMatchObject({
    ok: true,
    result: { ok: true },
    state: { unlocked: true, entries: [entry], recoveryQuestion: "母亲的名字" },
  });
});

it("手动锁定、系统锁屏与空闲锁定都清除秘密并拒绝后续操作", async () => {
  for (const trigger of ["user", "system", "idle"] as const) {
    let clock = 1_000_000;
    const { ports } = fakePorts(() => clock, path.join(userDataDir, `${trigger}.json`));
    const { host, sessionId } = await unlockedHost(ports);
    await host.handle({ type: "save-entries", entries: [entry], sessionId });
    await host.handle({ type: "update-settings", partial: { idleLockMs: 60_000 } });
    const events: ClientEvent[] = [];
    host.subscribe((event) => events.push(event));

    if (trigger === "user") {
      await host.handle({ type: "lock" });
    } else if (trigger === "system") {
      await host.lock("system");
    } else {
      clock += 60_000;
      expect(await host.checkIdleLock()).toBe(true);
    }

    expect(events.at(-1)).toMatchObject({
      revision: expect.any(Number),
      state: { unlocked: false, entries: [], lockReason: trigger },
    });
    expect(await host.handle({ type: "is-authorized", sessionId })).toMatchObject({
      ok: true,
      result: false,
    });
    expect(
      await host.handle({ type: "save-entries", entries: [secondEntry], sessionId }),
    ).toMatchObject({ ok: true, result: false });

    const locked = await host.handle({ type: "hydrate" });
    expect(locked).toMatchObject({
      ok: true,
      state: { hasVault: true, unlocked: false, entries: [], lockReason: trigger },
    });
    expect(locked.ok && locked.state.sessionId).toBeUndefined();
  }
});

it("整库重置要求当前解锁会话，成功后磁盘与重启状态都不再保留保险库", async () => {
  const { ports } = fakePorts();
  const { host, sessionId } = await unlockedHost(ports);
  await host.handle({ type: "save-entries", entries: [entry], sessionId });
  await host.handle({ type: "lock" });

  expect(await host.handle({ type: "reset-vault", sessionId })).toEqual({
    ok: false,
    error: "请先解锁保险库",
  });
  const restarted = createClientHost(restartedPorts(ports));
  await restarted.handle({ type: "hydrate" });
  expect(await restarted.handle({ type: "unlock-pin", pin: onboarding.pin })).toMatchObject({
    ok: true,
    result: { ok: true },
    state: { entries: [entry] },
  });

  const unlocked = await restarted.handle({ type: "unlock-pin", pin: onboarding.pin });
  if (!unlocked.ok || unlocked.state.sessionId === undefined) {
    throw new Error("expected an unlocked session");
  }
  expect(await restarted.handle({ type: "reset-vault", sessionId: "stale-session" })).toEqual({
    ok: false,
    error: "请先解锁保险库",
  });
  expect(
    await restarted.handle({ type: "reset-vault", sessionId: unlocked.state.sessionId }),
  ).toMatchObject({
    ok: true,
    result: true,
    state: { hasVault: false, unlocked: false, entries: [] },
  });

  const afterReset = createClientHost(restartedPorts(ports));
  expect(await afterReset.handle({ type: "hydrate" })).toMatchObject({
    ok: true,
    state: { hasVault: false, unlocked: false, entries: [] },
  });
});

it("整库重置清理 Desktop 迁移归档", async () => {
  const { ports } = fakePorts();
  const clearMigrationArchives = vi.fn(async () => undefined);
  const host = createClientHost({ ...ports, clearMigrationArchives });
  const created = await host.handle({ type: "create-vault", input: onboarding });
  if (!created.ok || created.state.sessionId === undefined) {
    throw new Error("expected an unlocked session");
  }

  expect(
    await host.handle({ type: "reset-vault", sessionId: created.state.sessionId }),
  ).toMatchObject({ ok: true, result: true });
  expect(clearMigrationArchives).toHaveBeenCalledOnce();
});

it("解锁会话只存在于进程内存，磁盘上没有明文秘密", async () => {
  const { ports } = fakePorts();
  const { host, sessionId } = await unlockedHost(ports);
  await host.handle({ type: "save-entries", entries: [entry], sessionId });

  expect(await readdir(userDataDir)).toEqual(["vault.json"]);
  const contents = await readFile(vaultFile, "utf8");
  expect(contents).not.toContain(entry.password);
  expect(contents).not.toContain(entry.username);
  expect(contents).not.toContain(sessionId);
});

it("已有保险库时拒绝再次创建，权威数据不被覆盖", async () => {
  const { ports } = fakePorts();
  const { host, sessionId } = await unlockedHost(ports);
  await host.handle({ type: "save-entries", entries: [entry], sessionId });
  await host.handle({ type: "lock" });

  expect(
    await host.handle({ type: "create-vault", input: { ...onboarding, pin: "999999" } }),
  ).toMatchObject({ ok: false });

  const restarted = createClientHost(restartedPorts(ports));
  await restarted.handle({ type: "hydrate" });
  expect(await restarted.handle({ type: "unlock-pin", pin: onboarding.pin })).toMatchObject({
    ok: true,
    result: { ok: true },
    state: { entries: [entry] },
  });
});

it("空闲锁定时长只接受支持的选项，写入保险库并按活动信号执行", async () => {
  let clock = 1_000_000;
  const { ports } = fakePorts(() => clock);
  const { host } = await unlockedHost(ports);

  expect(
    await host.handle({ type: "update-settings", partial: { idleLockMs: 45_000 } }),
  ).toMatchObject({ ok: false });
  expect(
    await host.handle({ type: "update-settings", partial: { clipboardClearMs: 45_000 } }),
  ).toMatchObject({ ok: false });
  expect(JSON.parse(await readFile(vaultFile, "utf8")).settings.idleLockMs).toBe(120_000);

  expect(
    await host.handle({ type: "update-settings", partial: { idleLockMs: 60_000 } }),
  ).toMatchObject({ ok: true, result: true });
  expect(JSON.parse(await readFile(vaultFile, "utf8")).settings.idleLockMs).toBe(60_000);

  clock += 59_999;
  expect(await host.handle({ type: "touch-activity" })).toMatchObject({ ok: true, result: false });
  clock += 60_000;
  expect(await host.checkIdleLock()).toBe(true);
  expect(await host.handle({ type: "hydrate" })).toMatchObject({
    ok: true,
    state: { unlocked: false, lockReason: "idle" },
  });
});

it("显示偏好只写本地 preferences.json，重启后保留且不进入保险库", async () => {
  const { ports } = fakePorts();
  const { host } = await unlockedHost(ports);

  expect(
    await host.handle({
      type: "update-settings",
      partial: { listMaskEnabled: false, currentSiteSegmentEnabled: false },
    }),
  ).toMatchObject({
    ok: true,
    result: true,
    state: { settings: { listMaskEnabled: false, currentSiteSegmentEnabled: false } },
  });

  const vault = JSON.parse(await readFile(vaultFile, "utf8"));
  expect(vault.settings.listMaskEnabled).toBe(true);
  expect(vault.settings.currentSiteSegmentEnabled).toBe(true);
  expect(JSON.parse(await readFile(preferencesFile, "utf8"))).toMatchObject({
    listMaskEnabled: false,
    currentSiteSegmentEnabled: false,
  });

  await host.handle({ type: "lock" });
  expect(
    await host.handle({ type: "update-settings", partial: { listMaskEnabled: true } }),
  ).toMatchObject({ ok: true, result: true });

  const restarted = createClientHost(restartedPorts(ports));
  expect(await restarted.handle({ type: "hydrate" })).toMatchObject({
    ok: true,
    state: {
      settings: { listMaskEnabled: true, currentSiteSegmentEnabled: false, idleLockMs: 120_000 },
    },
  });
});

it("本地偏好不覆盖共享安全设置，外部安全更新在重新 hydrate 后可见", async () => {
  const { ports } = fakePorts();
  const { host } = await unlockedHost(ports);
  await host.handle({ type: "update-settings", partial: { idleLockMs: 300_000 } });
  await host.handle({ type: "update-settings", partial: { listMaskEnabled: false } });
  expect(JSON.parse(await readFile(vaultFile, "utf8")).settings.idleLockMs).toBe(300_000);

  await host.handle({ type: "lock" });
  await createVaultService(createFileVaultStorage(vaultFile)).updateVaultSettings({
    idleLockMs: 60_000,
  });

  expect(await host.handle({ type: "hydrate" })).toMatchObject({
    ok: true,
    state: { settings: { idleLockMs: 60_000, listMaskEnabled: false } },
  });
  expect(JSON.parse(await readFile(preferencesFile, "utf8"))).not.toHaveProperty("idleLockMs");
});

it("共享同一保险库的两个客户端，活动信号互不延长对方会话", async () => {
  let clock = 1_000_000;
  const { ports } = fakePorts(() => clock);
  const { host: desktop } = await unlockedHost(ports);
  const extensionLike = createClientHost({
    ...ports,
    vaultStorage: createFileVaultStorage(vaultFile),
    sessionStorage: createMemorySessionStorage(),
  });
  await extensionLike.handle({ type: "hydrate" });
  expect(await extensionLike.handle({ type: "unlock-pin", pin: onboarding.pin })).toMatchObject({
    ok: true,
    result: { ok: true },
  });

  const vaultBefore = await readFile(vaultFile, "utf8");
  clock += 60_000;
  expect(await extensionLike.handle({ type: "touch-activity" })).toMatchObject({
    ok: true,
    result: false,
  });
  expect(await readFile(vaultFile, "utf8")).toBe(vaultBefore);

  clock += 60_000;
  expect(await desktop.checkIdleLock()).toBe(true);
  expect(await extensionLike.checkIdleLock()).toBe(false);
  expect(await desktop.handle({ type: "touch-activity" })).toMatchObject({
    ok: true,
    result: false,
  });

  clock += 60_000;
  expect(await extensionLike.checkIdleLock()).toBe(true);
});

it("上次页面只接受应用内路径，重启后可读回且不触碰保险库", async () => {
  const { ports } = fakePorts();
  const host = createClientHost(ports);
  await host.handle({ type: "hydrate" });

  expect(await resultOf(host, { type: "save-last-page", path: "/settings" })).toBe(true);
  expect(await resultOf(host, { type: "get-last-page" })).toBe("/settings");
  for (const invalid of ["/unlock", "/welcome", "https://example.com", "/settings/unknown"]) {
    expect(await resultOf(host, { type: "save-last-page", path: invalid })).toBe(false);
  }
  expect(await resultOf(host, { type: "get-last-page" })).toBe("/settings");
  expect(await readdir(userDataDir)).toEqual(["preferences.json"]);

  const restarted = createClientHost(restartedPorts(ports));
  expect(await resultOf(restarted, { type: "get-last-page" })).toBe("/settings");
});

it("无保险库 Desktop 显式授权迁移后才能生成配对码", async () => {
  const { ports } = fakePorts();
  const credentials = createFileClientCredentialStore(
    path.join(userDataDir, "paired-clients.json"),
    createTestProtector(),
  );
  const pairing = createPairingManager({ credentials, createCode: () => "ABCD2345" });
  const host = createClientHost({ ...ports, pairing });

  await host.handle({ type: "hydrate" });

  expect(await host.handle({ type: "create-pairing-code" })).toEqual({
    ok: false,
    error: "请先授权迁移",
  });
  expect(await host.handle({ type: "authorize-migration" })).toMatchObject({
    ok: true,
    state: { hasVault: false, unlocked: false, migrationAuthorized: true },
  });
  expect(await host.handle({ type: "create-pairing-code" })).toMatchObject({
    ok: true,
    result: { ok: true, code: { value: "ABCD2345" } },
  });

  await host.handle({ type: "lock" });
  expect(await host.handle({ type: "create-pairing-code" })).toEqual({
    ok: false,
    error: "请先授权迁移",
  });
});

it("创建保险库后可配对，已有保险库仍要求解锁并授权客户端", async () => {
  const { ports } = fakePorts();
  const credentials = createFileClientCredentialStore(
    path.join(userDataDir, "paired-clients.json"),
    createTestProtector(),
  );
  const pairing = createPairingManager({ credentials, createCode: () => "ABCD2345" });
  const host = createClientHost({ ...ports, pairing });
  const events: ClientEvent[] = [];
  host.subscribe((event) => events.push(event));

  await host.handle({ type: "hydrate" });
  expect(await host.handle({ type: "create-pairing-code" })).toEqual({
    ok: false,
    error: "请先授权迁移",
  });
  const created = await host.handle({ type: "create-vault", input: onboarding });
  expect(created).toMatchObject({
    ok: true,
    state: { pairing: { credentialStorageAvailable: true, clients: [] } },
  });
  expect(await host.handle({ type: "authorize-migration" })).toEqual({
    ok: false,
    error: "请通过设置管理配对",
  });
  expect(await host.handle({ type: "create-pairing-code" })).toMatchObject({
    ok: true,
    result: { ok: true, code: { value: "ABCD2345" } },
  });

  await host.handle({ type: "lock" });
  expect(await host.handle({ type: "create-pairing-code" })).toEqual({
    ok: false,
    error: "请先解锁保险库",
  });
  await host.handle({ type: "unlock-pin", pin: onboarding.pin });

  expect(await host.handle({ type: "create-pairing-code" })).toMatchObject({
    ok: true,
    result: { ok: true, code: { value: "ABCD2345" } },
    state: { pairing: { code: { value: "ABCD2345" } } },
  });

  expect(await pairing.redeem("ABCD-2345", "工作资料")).toMatchObject({
    ok: true,
    client: { clientName: "工作资料" },
  });
  expect(events.at(-1)?.state.pairing).toMatchObject({
    code: undefined,
    clients: [{ clientName: "工作资料" }],
  });

  const generatedAgain = await host.handle({ type: "create-pairing-code" });
  expect(generatedAgain).toMatchObject({ ok: true, state: { pairing: { code: {} } } });

  const locked = await host.handle({ type: "lock" });
  expect(locked).toMatchObject({ ok: true, state: { pairing: { code: undefined } } });
  expect(events.at(-1)?.state.pairing?.code).toBeUndefined();
});

it("系统凭据存储不可用时，Desktop 报告配对已停用", async () => {
  const { ports } = fakePorts();
  const credentials = createFileClientCredentialStore(
    path.join(userDataDir, "paired-clients.json"),
    createTestProtector(false),
  );
  const host = createClientHost({
    ...ports,
    pairing: createPairingManager({ credentials }),
  });
  await host.handle({ type: "create-vault", input: onboarding });

  expect(await host.handle({ type: "create-pairing-code" })).toMatchObject({
    ok: true,
    result: { ok: false, error: { code: "pairing-unavailable" } },
    state: { pairing: { credentialStorageAvailable: false } },
  });
});

it("整库重置取消待确认迁移，旧扩展保险库不会重新成为权威", async () => {
  const { ports } = fakePorts();
  const storage = createFileEnvelopeStorage(
    ports.vaultStorage,
    path.join(userDataDir, "sync-state.json"),
  );
  const serialize = createSerialQueue();
  const migrations = createMigrationManager({
    storage,
    serialize,
    retainVault: (vault) =>
      writeFileAtomic(
        path.join(userDataDir, "vault.before-migration-m-1.json"),
        JSON.stringify(vault),
      ),
    createId: () => "m-1",
  });
  const syncedStorage = createSyncedVaultStorage({ storage, vaultStorage: ports.vaultStorage });
  const host = createClientHost({
    ...ports,
    vaultStorage: syncedStorage,
    envelopes: storage,
    migrations,
    serializeVault: serialize,
  });
  const created = await createVaultService(syncedStorage).createVault(onboarding);
  await migrations.stage(
    { clientId: "client-1", clientName: "工作资料", vault: created.vault },
    () => true,
  );
  const unlocked = await host.handle({ type: "unlock-pin", pin: onboarding.pin });
  if (!unlocked.ok || unlocked.state.sessionId === undefined) {
    throw new Error("expected an unlocked session");
  }
  expect(migrations.snapshot()).toBeDefined();

  expect(
    await host.handle({ type: "reset-vault", sessionId: unlocked.state.sessionId }),
  ).toMatchObject({ ok: true, result: true, state: { hasVault: false, unlocked: false } });
  expect(migrations.snapshot()).toBeUndefined();
  expect(migrations.status("m-1")).toEqual({ status: "cancelled" });
});

it("迁移需在解锁的 Desktop 上确认，采用扩展保险库后清除当前解锁会话", async () => {
  const { ports } = fakePorts();
  const storage = createFileEnvelopeStorage(
    ports.vaultStorage,
    path.join(userDataDir, "sync-state.json"),
  );
  const serialize = createSerialQueue();
  const migrations = createMigrationManager({
    storage,
    serialize,
    retainVault: (vault) =>
      writeFileAtomic(
        path.join(userDataDir, "vault.before-migration-m-1.json"),
        JSON.stringify(vault),
      ),
    createId: () => "m-1",
  });
  const syncedStorage = createSyncedVaultStorage({ storage, vaultStorage: ports.vaultStorage });
  const host = createClientHost({
    ...ports,
    vaultStorage: syncedStorage,
    envelopes: storage,
    migrations,
    serializeVault: serialize,
  });
  const created = await createVaultService(syncedStorage).createVault(onboarding);
  await migrations.stage(
    {
      clientId: "client-1",
      clientName: "工作资料",
      vault: created.vault,
    },
    () => true,
  );

  const hydrated = await host.handle({ type: "hydrate" });
  expect(hydrated).toMatchObject({
    ok: true,
    state: {
      hasVault: true,
      unlocked: false,
      migration: {
        status: "pending",
        clientName: "工作资料",
      },
    },
  });
  expect(await host.handle({ type: "resolve-migration", decision: "keep-desktop" })).toEqual({
    ok: false,
    error: "请先解锁保险库",
  });

  await host.handle({ type: "unlock-pin", pin: "123456" });
  expect(await host.handle({ type: "resolve-migration", decision: "keep-desktop" })).toMatchObject({
    ok: true,
    state: { unlocked: true, migration: undefined },
  });

  await migrations.stage(
    {
      clientId: "client-1",
      clientName: "工作资料",
      vault: created.vault,
    },
    () => true,
  );
  expect(
    await host.handle({ type: "resolve-migration", decision: "adopt-extension" }),
  ).toMatchObject({
    ok: true,
    result: true,
    state: { unlocked: false, migration: undefined },
  });
  expect(
    JSON.parse(await readFile(path.join(userDataDir, "vault.before-migration-m-1.json"), "utf8")),
  ).toEqual(created.vault);
});

it("无保险库 Desktop 可采用扩展保险库并立即进入锁定状态", async () => {
  const { ports } = fakePorts();
  const extensionVault = await createVaultService(
    createFileVaultStorage(path.join(userDataDir, "extension-vault.json")),
  ).createVault(onboarding);
  const storage = createFileEnvelopeStorage(
    ports.vaultStorage,
    path.join(userDataDir, "sync-state.json"),
  );
  const serialize = createSerialQueue();
  const migrations = createMigrationManager({
    storage,
    serialize,
    retainVault: async () => undefined,
    createId: () => "m-1",
  });
  const syncedStorage = createSyncedVaultStorage({ storage, vaultStorage: ports.vaultStorage });
  const host = createClientHost({
    ...ports,
    vaultStorage: syncedStorage,
    envelopes: storage,
    migrations,
    serializeVault: serialize,
  });
  await host.handle({ type: "hydrate" });
  await migrations.stage(
    { clientId: "client-1", clientName: "工作资料", vault: extensionVault.vault },
    () => true,
  );
  expect(await host.handle({ type: "resolve-migration", decision: "adopt-extension" })).toEqual({
    ok: false,
    error: "请先授权迁移",
  });

  await host.handle({ type: "authorize-migration" });

  expect(
    await host.handle({ type: "resolve-migration", decision: "adopt-extension" }),
  ).toMatchObject({
    ok: true,
    result: true,
    state: { hasVault: true, unlocked: false, migrationAuthorized: false, entries: [] },
  });
  await expect(host.handle({ type: "unlock-pin", pin: onboarding.pin })).resolves.toMatchObject({
    ok: true,
    result: { ok: true },
  });
});

it("已有保险库时，水合前不能生成配对码", async () => {
  const { ports } = fakePorts();
  await createVaultService(ports.vaultStorage).createVault(onboarding);
  const credentials = createFileClientCredentialStore(
    path.join(userDataDir, "paired-clients.json"),
    createTestProtector(),
  );
  const host = createClientHost({
    ...ports,
    pairing: createPairingManager({ credentials }),
  });

  expect(await host.handle({ type: "create-pairing-code" })).toEqual({
    ok: false,
    error: "请先解锁保险库",
  });
});
