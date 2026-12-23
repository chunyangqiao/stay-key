import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  createSerialQueue,
  createVaultService,
  encryptVaultPayload,
  resetPinVault,
} from "@stay-key/core";
import {
  SYNC_PROTOCOL_VERSION,
  SYNC_PROTOCOL_VERSION_HEADER,
  SYNC_SERVICE_PATHS,
  SYNC_WEBSOCKET_PROTOCOL_VERSION_PARAM,
  parseSyncEnvelope,
} from "@stay-key/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WebSocket } from "ws";

import { writeFileAtomic } from "@/main/atomic-file";
import { createFileClientCredentialStore } from "@/main/client-credentials";
import { createClientHost } from "@/main/client-host";
import { createFileEnvelopeStorage } from "@/main/envelope-storage";
import { createMigrationManager } from "@/main/migration";
import { createPairingManager } from "@/main/pairing";
import { startSyncService } from "@/main/sync-service";
import { createSyncedVaultStorage } from "@/main/synced-vault-storage";
import { createFileVaultStorage } from "@/main/vault-storage";

import { createTestProtector, hostPorts, onboarding } from "./helpers";

import type { ClientHost, ClientHostPorts } from "@/main/client-host";
import type { PreferencesStorage } from "@/main/preferences-storage";
import type { SyncService } from "@/main/sync-service";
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

let userDataDir: string;
let vaultPath: string;
let authority: Authority | undefined;

type Authority = {
  host: ClientHost;
  service: SyncService;
  token: string;
  pairing: ReturnType<typeof createPairingManager>;
};

beforeEach(async () => {
  userDataDir = await mkdtemp(path.join(tmpdir(), "stay-key-continuous-"));
  vaultPath = path.join(userDataDir, "vault.json");
});

afterEach(async () => {
  await authority?.service.stop();
  authority = undefined;
  await rm(userDataDir, { recursive: true, force: true });
});

async function startAuthority(overrides: Partial<ClientHostPorts> = {}): Promise<Authority> {
  const vaultStorage = createFileVaultStorage(vaultPath);
  const credentials = createFileClientCredentialStore(
    path.join(userDataDir, "paired-clients.json"),
    createTestProtector(),
  );
  const pairing = createPairingManager({ credentials });
  const serialize = createSerialQueue();
  const envelopeStorage = createFileEnvelopeStorage(
    vaultStorage,
    path.join(userDataDir, "sync-state.json"),
  );
  const syncedVaultStorage = createSyncedVaultStorage({
    storage: envelopeStorage,
    vaultStorage,
  });
  const migrations = createMigrationManager({
    storage: envelopeStorage,
    serialize,
    retainVault: (vault, migrationId) =>
      writeFileAtomic(
        path.join(userDataDir, `vault.before-migration-${migrationId}.json`),
        JSON.stringify(vault),
      ),
  });
  const service = await startSyncService({
    storage: envelopeStorage,
    credentials,
    pairing,
    migrations,
    serialize,
    port: 0,
  });
  const host = createClientHost({
    ...hostPorts(userDataDir),
    vaultStorage: syncedVaultStorage,
    envelopes: envelopeStorage,
    serializeVault: serialize,
    withAuthRevisionBump: (action) => syncedVaultStorage.withAuthRevisionBump(action),
    pairing,
    migrations,
    ...overrides,
  });
  const code = pairing.createCode();
  if (!code.ok) {
    throw new Error(code.error.code);
  }
  const redeemed = await pairing.redeem(code.code.value, "测试扩展");
  if (!redeemed.ok) {
    throw new Error(redeemed.error.code);
  }
  return { host, service, token: redeemed.client.token, pairing };
}

function serviceUrl(authority: Authority, pathname: string): string {
  return `http://127.0.0.1:${String(authority.service.port)}${pathname}`;
}

function authorizedFetch(authority: Authority, pathname: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${authority.token}`);
  headers.set(SYNC_PROTOCOL_VERSION_HEADER, String(SYNC_PROTOCOL_VERSION));
  return fetch(serviceUrl(authority, pathname), { ...init, headers });
}

async function currentEnvelope(authority: Authority): Promise<SyncEnvelope> {
  const response = await authorizedFetch(authority, SYNC_SERVICE_PATHS.envelope);
  const parsed = parseSyncEnvelope(await response.json());
  if (!parsed.ok) {
    throw new Error(JSON.stringify(parsed.error));
  }
  return parsed.envelope;
}

function openEvents(authority: Authority): WebSocket {
  return new WebSocket(
    `ws://127.0.0.1:${String(authority.service.port)}${SYNC_SERVICE_PATHS.events}?token=${encodeURIComponent(authority.token)}&${SYNC_WEBSOCKET_PROTOCOL_VERSION_PARAM}=${String(SYNC_PROTOCOL_VERSION)}`,
  );
}

function nextEvent(socket: WebSocket): Promise<unknown> {
  return new Promise((resolve, reject) => {
    socket.once("message", (data) => resolve(JSON.parse(data.toString())));
    socket.once("error", reject);
  });
}

async function unlockedHost(authority: Authority): Promise<string> {
  await authority.host.handle({ type: "hydrate" });
  const created = await authority.host.handle({ type: "create-vault", input: onboarding });
  if (!created.ok) {
    throw new Error(created.error);
  }
  const sessionId = created.state.sessionId;
  if (sessionId === undefined) {
    throw new Error("expected an unlocked session after creating the vault");
  }
  return sessionId;
}

it("Desktop 整库重置广播 vault-reset，重连仍报告重置修订", async () => {
  authority = await startAuthority();
  const sessionId = await unlockedHost(authority);
  await authority.host.handle({ type: "save-entries", entries: [ENTRY], sessionId });

  const socket = openEvents(authority);
  const ready = nextEvent(socket);
  await once(socket, "open");
  await ready;

  const resetEvent = nextEvent(socket);
  const reset = await authority.host.handle({ type: "reset-vault", sessionId });
  expect(reset).toMatchObject({
    ok: true,
    result: true,
    state: { hasVault: false, unlocked: false, entries: [] },
  });
  expect(await resetEvent).toEqual({
    protocolVersion: 3,
    type: "vault-reset",
    syncRevision: 3,
    authRevision: 2,
  });
  expect((await authorizedFetch(authority, SYNC_SERVICE_PATHS.envelope)).status).toBe(204);
  socket.close();
  await once(socket, "close");

  const reconnected = openEvents(authority);
  const resetReady = nextEvent(reconnected);
  await once(reconnected, "open");
  expect(await resetReady).toEqual({
    protocolVersion: 3,
    type: "vault-reset",
    syncRevision: 3,
    authRevision: 2,
  });
  reconnected.close();

  const created = await authority.host.handle({ type: "create-vault", input: onboarding });
  expect(created).toMatchObject({ ok: true, state: { hasVault: true, unlocked: true } });
  expect(await currentEnvelope(authority)).toMatchObject({ syncRevision: 4, authRevision: 2 });
});

it("Desktop 本地保存条目后提升同步修订并广播给已配对客户端", async () => {
  authority = await startAuthority();
  const sessionId = await unlockedHost(authority);

  const socket = openEvents(authority);
  const ready = nextEvent(socket);
  await once(socket, "open");
  expect(await ready).toEqual({
    protocolVersion: 3,
    type: "ready",
    syncRevision: 1,
    authRevision: 1,
  });

  const updated = nextEvent(socket);
  const saved = await authority.host.handle({
    type: "save-entries",
    entries: [ENTRY],
    sessionId,
  });
  expect(saved.ok).toBe(true);
  expect(await updated).toEqual({
    protocolVersion: 3,
    type: "envelope-updated",
    syncRevision: 2,
    authRevision: 1,
  });

  const envelope = await currentEnvelope(authority);
  expect(envelope.syncRevision).toBe(2);
  const reader = createVaultService({
    read: () => createFileVaultStorage(vaultPath).read(),
    async write() {},
    async clear() {},
  });
  const unlocked = await reader.unlockWithPin(onboarding.pin);
  if (!unlocked.ok) {
    throw new Error("expected the committed vault to unlock with the same PIN");
  }
  expect(unlocked.payload.entries).toEqual([ENTRY]);
  socket.close();
});

function putEnvelope(authority: Authority, body: unknown): Promise<Response> {
  return authorizedFetch(authority, SYNC_SERVICE_PATHS.envelope, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function hostSnapshot(host: ClientHost) {
  const response = await host.handle({ type: "hydrate" });
  if (!response.ok) {
    throw new Error(response.error);
  }
  return response.state;
}

async function readOnlyService() {
  const fileStorage = createFileVaultStorage(vaultPath);
  return createVaultService({
    read: () => fileStorage.read(),
    async write() {},
    async clear() {},
  });
}

function blockPreferenceUpdate() {
  let start = () => {};
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  let release = () => {};
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const storage = hostPorts(userDataDir).preferences;
  const preferences: PreferencesStorage = {
    ...storage,
    async update(patch) {
      start();
      await blocked;
      return storage.update(patch);
    },
  };
  return { preferences, started, release };
}

it("其他客户端提交版本匹配的快照后，Desktop 已解锁会话直接看到新条目", async () => {
  authority = await startAuthority();
  const sessionId = await unlockedHost(authority);
  await authority.host.handle({ type: "save-entries", entries: [ENTRY], sessionId });
  const current = await currentEnvelope(authority);

  const reader = await readOnlyService();
  const unlocked = await reader.unlockWithPin(onboarding.pin);
  if (!unlocked.ok) {
    throw new Error("expected the vault to unlock");
  }
  const remoteVault = await encryptVaultPayload(unlocked.dek, current.vault, {
    entries: [REMOTE_ENTRY],
  });
  const written = await putEnvelope(authority, { ...current, vault: remoteVault });
  expect(written.status).toBe(200);

  const state = await hostSnapshot(authority.host);
  expect(state.unlocked).toBe(true);
  expect(state.sessionId).toBe(sessionId);
  expect(state.entries).toEqual([REMOTE_ENTRY]);
});

it("其他客户端提升认证修订后，Desktop 会话立即锁定并要求重新解锁", async () => {
  const { preferences, started, release } = blockPreferenceUpdate();
  const copySecret = vi.fn(async () => undefined);
  authority = await startAuthority({ copySecret, preferences });
  const sessionId = await unlockedHost(authority);
  await authority.host.handle({ type: "save-entries", entries: [ENTRY], sessionId });
  const current = await currentEnvelope(authority);
  const reader = await readOnlyService();
  const unlocked = await reader.unlockWithPin(onboarding.pin);
  if (!unlocked.ok) {
    throw new Error("expected the original PIN to unlock");
  }
  const vault = await resetPinVault({ dek: unlocked.dek, vault: current.vault, pin: "654321" });

  const preference = authority.host.handle({
    type: "update-settings",
    partial: { listMaskEnabled: false },
  });
  await started;
  const copy = authority.host.handle({ type: "copy-text", value: ENTRY.password });
  try {
    const written = await putEnvelope(authority, {
      ...current,
      vault,
      authRevision: current.authRevision + 1,
    });
    expect(written.status).toBe(200);
  } finally {
    release();
  }
  await preference;
  await expect(copy).resolves.toMatchObject({ ok: false });
  expect(copySecret).not.toHaveBeenCalled();

  const state = await hostSnapshot(authority.host);
  expect(state.unlocked).toBe(false);
  expect(state.hasVault).toBe(true);
  expect(state.entries).toEqual([]);
  await expect(authority.host.handle({ type: "is-authorized", sessionId })).resolves.toMatchObject({
    result: false,
  });
  await expect(
    authority.host.handle({ type: "unlock-pin", pin: onboarding.pin }),
  ).resolves.toMatchObject({
    result: { ok: false },
  });
  await expect(authority.host.handle({ type: "unlock-pin", pin: "654321" })).resolves.toMatchObject(
    {
      result: { ok: true },
      state: { entries: [ENTRY] },
    },
  );
});

it("远端认证修订会锁定 Desktop 并阻止生成配对码", async () => {
  const active = await startAuthority();
  authority = active;
  await unlockedHost(active);
  const current = await currentEnvelope(active);
  const reader = await readOnlyService();
  const unlocked = await reader.unlockWithPin(onboarding.pin);
  if (!unlocked.ok) {
    throw new Error("expected the original PIN to unlock");
  }
  const vault = await resetPinVault({ dek: unlocked.dek, vault: current.vault, pin: "654321" });

  expect(
    (
      await putEnvelope(active, {
        ...current,
        vault,
        authRevision: current.authRevision + 1,
      })
    ).status,
  ).toBe(200);

  await vi.waitFor(async () => {
    expect((await hostSnapshot(active.host)).unlocked).toBe(false);
  });
  expect(await active.host.handle({ type: "create-pairing-code" })).toEqual({
    ok: false,
    error: "请先解锁保险库",
  });
});

it("Desktop 用最新的加密快照更改 PIN，即使请求先于远端快照排队", async () => {
  const { preferences, started, release } = blockPreferenceUpdate();
  authority = await startAuthority({ preferences });
  await unlockedHost(authority);
  const current = await currentEnvelope(authority);
  const reader = await readOnlyService();
  const unlocked = await reader.unlockWithPin(onboarding.pin);
  if (!unlocked.ok) {
    throw new Error("expected the original PIN to unlock");
  }
  const vault = await encryptVaultPayload(unlocked.dek, current.vault, { entries: [ENTRY] });

  const preference = authority.host.handle({
    type: "update-settings",
    partial: { listMaskEnabled: false },
  });
  await started;
  const reset = authority.host.handle({ type: "reset-pin", pin: "654321" });
  try {
    expect((await putEnvelope(authority, { ...current, vault })).status).toBe(200);
  } finally {
    release();
  }
  await preference;
  await expect(reset).resolves.toMatchObject({ result: true });
  expect(await currentEnvelope(authority)).toMatchObject({ authRevision: 2, syncRevision: 3 });
  await expect(reader.unlockWithPin("654321")).resolves.toMatchObject({
    ok: true,
    payload: { entries: [ENTRY] },
  });
});

it("Desktop 重设 PIN 提升认证修订并广播，自身会话保持解锁", async () => {
  authority = await startAuthority();
  await unlockedHost(authority);

  const socket = openEvents(authority);
  await once(socket, "open");
  await nextEvent(socket);

  const updated = nextEvent(socket);
  const reset = await authority.host.handle({ type: "reset-pin", pin: "654321" });
  expect(reset.ok).toBe(true);
  expect(await updated).toEqual({
    protocolVersion: 3,
    type: "envelope-updated",
    syncRevision: 2,
    authRevision: 2,
  });

  const state = await hostSnapshot(authority.host);
  expect(state.unlocked).toBe(true);
  const envelope = await currentEnvelope(authority);
  expect(envelope.authRevision).toBe(2);
  const reader = await readOnlyService();
  await expect(reader.unlockWithPin("654321")).resolves.toMatchObject({ ok: true });
  socket.close();
});

it("Desktop 更换恢复材料后，锁定期间仍可传输加密快照", async () => {
  authority = await startAuthority();
  await unlockedHost(authority);

  await expect(
    authority.host.handle({
      type: "update-recovery",
      question: "新的安全问题",
      answer: "new-answer-1",
    }),
  ).resolves.toMatchObject({ result: true, state: { unlocked: true } });
  const reader = await readOnlyService();
  const unlocked = await reader.unlockWithRecoveryAnswer("new-answer-1");
  if (!unlocked.ok) {
    throw new Error("expected the updated recovery answer to unlock");
  }
  await authority.host.lock("user");

  const current = await currentEnvelope(authority);
  expect(current).toMatchObject({ authRevision: 2, syncRevision: 2 });
  const vault = await encryptVaultPayload(unlocked.dek, current.vault, { entries: [ENTRY] });
  const written = await putEnvelope(authority, { ...current, vault });
  expect(written.status).toBe(200);
  expect(await currentEnvelope(authority)).toMatchObject({
    authRevision: 2,
    syncRevision: 3,
    vault,
  });
  expect(await hostSnapshot(authority.host)).toMatchObject({ unlocked: false, entries: [] });
  await expect(
    authority.host.handle({ type: "unlock-pin", pin: onboarding.pin }),
  ).resolves.toMatchObject({
    result: { ok: true },
    state: { entries: [ENTRY] },
  });
});

it("共享空闲锁定设置随信封同步，用户名遮罩只写本地偏好", async () => {
  authority = await startAuthority();
  await unlockedHost(authority);

  const shared = await authority.host.handle({
    type: "update-settings",
    partial: { idleLockMs: 300_000, clipboardClearMs: 60_000 },
  });
  expect(shared.ok).toBe(true);
  const afterShared = await currentEnvelope(authority);
  expect(afterShared.syncRevision).toBe(2);
  expect(afterShared.vault.settings.idleLockMs).toBe(300_000);
  expect(afterShared.vault.settings.clipboardClearMs).toBe(60_000);

  const display = await authority.host.handle({
    type: "update-settings",
    partial: { listMaskEnabled: false },
  });
  if (!display.ok) {
    throw new Error(display.error);
  }
  expect(display.state.settings.listMaskEnabled).toBe(false);
  const afterDisplay = await currentEnvelope(authority);
  expect(afterDisplay.syncRevision).toBe(2);
  expect(afterDisplay.vault.settings.listMaskEnabled).toBe(true);
});

it("重连后的事件流报告最新修订", async () => {
  authority = await startAuthority();
  const sessionId = await unlockedHost(authority);
  await authority.host.handle({ type: "save-entries", entries: [ENTRY], sessionId });

  const first = openEvents(authority);
  await once(first, "open");
  await nextEvent(first);
  first.close();
  await once(first, "close");

  const reconnected = openEvents(authority);
  const ready = nextEvent(reconnected);
  await once(reconnected, "open");
  expect(await ready).toEqual({
    protocolVersion: 3,
    type: "ready",
    syncRevision: 2,
    authRevision: 1,
  });
  reconnected.close();
});

it("Desktop 写入后所有已配对客户端都收到更新通知", async () => {
  authority = await startAuthority();
  const sessionId = await unlockedHost(authority);
  const code = authority.pairing.createCode();
  if (!code.ok) {
    throw new Error(code.error.code);
  }
  const second = await authority.pairing.redeem(code.code.value, "第二个扩展");
  if (!second.ok) {
    throw new Error(second.error.code);
  }

  const firstSocket = openEvents(authority);
  const secondSocket = new WebSocket(
    `ws://127.0.0.1:${String(authority.service.port)}${SYNC_SERVICE_PATHS.events}?token=${encodeURIComponent(second.client.token)}&${SYNC_WEBSOCKET_PROTOCOL_VERSION_PARAM}=${String(SYNC_PROTOCOL_VERSION)}`,
  );
  await Promise.all([once(firstSocket, "open"), once(secondSocket, "open")]);
  await Promise.all([nextEvent(firstSocket), nextEvent(secondSocket)]);

  const firstUpdate = nextEvent(firstSocket);
  const secondUpdate = nextEvent(secondSocket);
  await authority.host.handle({ type: "save-entries", entries: [ENTRY], sessionId });
  expect(await firstUpdate).toEqual({
    protocolVersion: 3,
    type: "envelope-updated",
    syncRevision: 2,
    authRevision: 1,
  });
  expect(await secondUpdate).toEqual({
    protocolVersion: 3,
    type: "envelope-updated",
    syncRevision: 2,
    authRevision: 1,
  });
  firstSocket.close();
  secondSocket.close();
});
