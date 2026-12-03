import { once } from "node:events";
import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  SYNC_PROTOCOL_VERSION,
  SYNC_PROTOCOL_VERSION_HEADER,
  SYNC_SERVICE_PATHS,
  SYNC_WEBSOCKET_PROTOCOL_VERSION_PARAM,
  parseSyncEnvelope,
  syncPairingResultSchema,
} from "@stay-key/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WebSocket } from "ws";

import { writeFileAtomic } from "@/main/atomic-file";
import { createFileClientCredentialStore } from "@/main/client-credentials";
import { createClientHost } from "@/main/client-host";
import { createFileEnvelopeStorage } from "@/main/envelope-storage";
import { createMigrationManager } from "@/main/migration";
import { createPairingManager } from "@/main/pairing";
import { createSerialQueue } from "@/main/serial-queue";
import { startSyncService } from "@/main/sync-service";
import { createFileVaultStorage } from "@/main/vault-storage";

import { createTestProtector, hostPorts, onboarding } from "./helpers";

import type { ClientCredentialStore } from "@/main/client-credentials";
import type { PairingManager } from "@/main/pairing";
import type { SyncService } from "@/main/sync-service";
import type { PersistedVault } from "@stay-key/core";
import type { SyncEnvelope } from "@stay-key/protocol";

const vault: PersistedVault = {
  version: 1,
  masterSalt: "CkHRjvWwJzPM332ibt6JjQ==",
  recoverySalt: "UdzQoy0CT/F/mPBJb0U54A==",
  recoveryQuestion: "第一只宠物的名字",
  wrappedDekByMaster: {
    iv: "WzzggtxJ5wVZ+5cx",
    ciphertext: "ekIEb7+Y/g2j0qbHsvCFU92RBFN6oyLuWPsD65kHjKNKvx1aMPeWQ+Rh+R/ATFG5",
  },
  wrappedDekByRecovery: {
    iv: "jqjJFBM1VM+Q5F4X",
    ciphertext: "UTKqHvMcNE71A1k64IVcYUaFJiQrGgAKL+EjlK9Pu+IazQLT4kKKFW8Ul4tYepup",
  },
  payload: {
    iv: "yY9coqqktfgfpAYX",
    ciphertext: "SregadPpePiydyXwlbZTiUs2Wkf1koAefdPuK2oCAzKba9Agu8QEd4ZGSaCE7Gc",
  },
  masterFailCount: 0,
  recoveryFailCount: 0,
  settings: {
    idleLockMs: 120000,
    clipboardClearMs: 30000,
    listMaskEnabled: true,
    currentSiteSegmentEnabled: true,
  },
};

function baseEnvelope(): SyncEnvelope {
  return {
    protocolVersion: SYNC_PROTOCOL_VERSION,
    syncRevision: 0,
    authRevision: 0,
    vault,
  };
}

let userDataDir: string;
let vaultPath: string;
let service: SyncService | undefined;
let credentials: ClientCredentialStore;
let pairing: PairingManager;
let token: string;

beforeEach(async () => {
  userDataDir = await mkdtemp(path.join(tmpdir(), "stay-key-sync-"));
  vaultPath = path.join(userDataDir, "vault.json");
});

afterEach(async () => {
  await service?.stop();
  service = undefined;
  await rm(userDataDir, { recursive: true, force: true });
});

async function start(): Promise<SyncService> {
  credentials = createFileClientCredentialStore(
    path.join(userDataDir, "paired-clients.json"),
    createTestProtector(),
  );
  await credentials.init();
  pairing = createPairingManager({ credentials });
  const code = pairing.createCode();
  if (!code.ok) {
    throw new Error(code.error.code);
  }
  const redeemed = await pairing.redeem(code.code.value, "测试扩展");
  if (!redeemed.ok) {
    throw new Error(redeemed.error.code);
  }
  token = redeemed.client.token;

  const serialize = createSerialQueue();
  const storage = createFileEnvelopeStorage(
    createFileVaultStorage(vaultPath),
    path.join(userDataDir, "sync-state.json"),
  );
  return startSyncService({
    storage,
    credentials,
    pairing,
    migrations: createMigrationManager({
      storage,
      serialize,
      retainVault: (vault) =>
        writeFileAtomic(
          path.join(userDataDir, "vault.before-migration.json"),
          JSON.stringify(vault),
        ),
    }),
    serialize,
    port: 0,
  });
}

function serviceUrl(service: SyncService, pathname: string): string {
  return `http://127.0.0.1:${String(service.port)}${pathname}`;
}

function authorizedFetch(service: SyncService, pathname: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${token}`);
  headers.set(SYNC_PROTOCOL_VERSION_HEADER, String(SYNC_PROTOCOL_VERSION));
  return fetch(serviceUrl(service, pathname), { ...init, headers });
}

function putEnvelope(service: SyncService, body: unknown): Promise<Response> {
  return authorizedFetch(service, SYNC_SERVICE_PATHS.envelope, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function putEnvelopeAs(service: SyncService, bearer: string, body: unknown): Promise<Response> {
  return fetch(serviceUrl(service, SYNC_SERVICE_PATHS.envelope), {
    method: "PUT",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${bearer}`,
      [SYNC_PROTOCOL_VERSION_HEADER]: String(SYNC_PROTOCOL_VERSION),
    },
    body: JSON.stringify(body),
  });
}

async function pairAnotherClient(clientName: string): Promise<string> {
  const code = pairing.createCode();
  if (!code.ok) {
    throw new Error(code.error.code);
  }
  const redeemed = await pairing.redeem(code.code.value, clientName);
  if (!redeemed.ok) {
    throw new Error(redeemed.error.code);
  }
  return redeemed.client.token;
}

async function envelopeOf(response: Response): Promise<SyncEnvelope> {
  const parsed = parseSyncEnvelope(await response.json());
  if (!parsed.ok) {
    throw new Error(JSON.stringify(parsed.error));
  }
  return parsed.envelope;
}

function nextEvent(socket: WebSocket): Promise<unknown> {
  return new Promise((resolve, reject) => {
    socket.once("message", (data) => {
      resolve(JSON.parse(data.toString()));
    });
    socket.once("error", reject);
  });
}

it("只撤销指定客户端，关闭其事件流并拒绝之后的连接", async () => {
  service = await start();
  const secondToken = await pairAnotherClient("另一个扩展");
  const clientId = pairing.snapshot().clients[0]?.clientId;
  if (clientId === undefined) {
    throw new Error("expected a paired client");
  }
  const open = (bearer: string) =>
    new WebSocket(
      `ws://127.0.0.1:${String(service?.port)}${SYNC_SERVICE_PATHS.events}?token=${bearer}&${SYNC_WEBSOCKET_PROTOCOL_VERSION_PARAM}=${String(SYNC_PROTOCOL_VERSION)}`,
    );
  const first = open(token);
  const second = open(secondToken);
  await Promise.all([nextEvent(first), nextEvent(second)]);
  expect((await putEnvelope(service, baseEnvelope())).status).toBe(200);
  await vi.waitFor(() =>
    expect(pairing.snapshot().clients).toEqual([
      expect.objectContaining({
        clientId,
        connected: true,
        lastConnectedAt: expect.any(Number),
        syncStatus: "up-to-date",
      }),
      expect.objectContaining({ connected: true, syncStatus: "pending" }),
    ]),
  );

  const closed = once(first, "close");
  await expect(pairing.revokeClient(clientId)).resolves.toBe(true);
  await closed;
  expect((await authorizedFetch(service, SYNC_SERVICE_PATHS.envelope)).status).toBe(401);
  expect((await putEnvelope(service, baseEnvelope())).status).toBe(401);
  await expect(once(open(token), "open")).rejects.toThrow(/401/);
  const updated = nextEvent(second);
  expect(
    (await putEnvelopeAs(service, secondToken, { ...baseEnvelope(), syncRevision: 1 })).status,
  ).toBe(200);
  expect(await updated).toMatchObject({ type: "envelope-updated", syncRevision: 2 });

  const restarted = createFileClientCredentialStore(
    path.join(userDataDir, "paired-clients.json"),
    createTestProtector(),
  );
  await restarted.init();
  expect(restarted.find(token)).toBeUndefined();
  expect(restarted.find(secondToken)).toMatchObject({
    clientName: "另一个扩展",
    lastConnectedAt: expect.any(Number),
  });
});

it("握手只在回环地址返回同步协议版本", async () => {
  service = await start();

  expect(service.host).toBe("127.0.0.1");
  const response = await fetch(serviceUrl(service, SYNC_SERVICE_PATHS.health));

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ protocolVersion: SYNC_PROTOCOL_VERSION });
});

it("读取返回加密信封，提交后提升同步修订并以原子替换保存", async () => {
  service = await start();
  const empty = await authorizedFetch(service, SYNC_SERVICE_PATHS.envelope);
  expect(empty.status).toBe(204);

  const submitted = baseEnvelope();
  const written = await putEnvelope(service, submitted);
  expect(written.status).toBe(200);
  const committed = await written.json();
  expect(committed).toEqual({ ...submitted, syncRevision: 1 });

  const readBack = await authorizedFetch(service, SYNC_SERVICE_PATHS.envelope);
  expect(readBack.status).toBe(200);
  expect(await readBack.json()).toEqual(committed);
  expect(JSON.parse(await readFile(vaultPath, "utf8"))).toEqual(vault);
  expect((await readdir(userDataDir)).sort()).toEqual([
    "paired-clients.json",
    "sync-state.json",
    "vault.json",
  ]);
  expect(
    (await readFile(path.join(userDataDir, "paired-clients.json"), "utf8")).includes(token),
  ).toBe(false);
});

it("只接受加密信封，明文秘密、未知字段和不兼容协议都被拒绝", async () => {
  service = await start();
  const committed = await envelopeOf(await putEnvelope(service, baseEnvelope()));

  for (const [path, extra] of [
    ["pin", { pin: "123456" }],
    ["recoveryAnswer", { recoveryAnswer: "Mochi the cat" }],
    ["dek", { dek: "raw-data-key" }],
    ["entries", { entries: [{ host: "example.com", password: "hunter2" }] }],
    ["vault.entries", { vault: { ...vault, entries: [{ password: "hunter2" }] } }],
  ] as const) {
    const response = await putEnvelope(service, { ...committed, ...extra });
    expect(response.status).toBe(400);
    const body = await response.text();
    expect(JSON.parse(body)).toMatchObject({ code: "invalid-envelope" });
    expect(body).toContain(JSON.stringify(path));
    expect(body).not.toContain("hunter2");
    expect(body).not.toContain("123456");
  }

  const readBack = await authorizedFetch(service, SYNC_SERVICE_PATHS.envelope);
  expect(await readBack.json()).toEqual(committed);

  const wrongProtocol = await putEnvelope(service, {
    ...committed,
    protocolVersion: SYNC_PROTOCOL_VERSION + 1,
  });
  expect(wrongProtocol.status).toBe(426);
  expect(await wrongProtocol.json()).toEqual({
    code: "protocol-incompatible",
    supportedProtocolVersion: SYNC_PROTOCOL_VERSION,
    receivedProtocolVersion: SYNC_PROTOCOL_VERSION + 1,
  });

  const wrongVaultVersion = await putEnvelope(service, {
    ...committed,
    vault: { ...vault, version: 2 },
  });
  expect(wrongVaultVersion.status).toBe(426);
  expect(await wrongVaultVersion.json()).toEqual({
    code: "vault-version-incompatible",
    supportedVaultVersion: 1,
    receivedVaultVersion: 2,
  });
});

it("基于旧同步修订的提交返回冲突，权威文件保持不变", async () => {
  service = await start();
  const first = await putEnvelope(service, baseEnvelope());
  expect(first.status).toBe(200);

  const stale = { ...vault, recoveryQuestion: "旧客户端提交" };
  const rejected = await putEnvelope(service, { ...baseEnvelope(), vault: stale });
  expect(rejected.status).toBe(409);
  expect(await rejected.json()).toEqual({
    code: "sync-conflict",
    expectedSyncRevision: 0,
    currentSyncRevision: 1,
  });

  const readBack = await authorizedFetch(service, SYNC_SERVICE_PATHS.envelope);
  expect(await readBack.json()).toMatchObject({ syncRevision: 1, vault });
});

it("两个客户端基于同一旧修订并发提交时只有一个成功，失败方不改动权威文件", async () => {
  service = await start();
  const other = await pairAnotherClient("第二个扩展");
  const base = baseEnvelope();
  const mine = { ...base, vault: { ...vault, recoveryQuestion: "客户端甲" } };
  const theirs = { ...base, vault: { ...vault, recoveryQuestion: "客户端乙" } };

  const [first, second] = await Promise.all([
    putEnvelopeAs(service, token, mine),
    putEnvelopeAs(service, other, theirs),
  ]);

  expect([first.status, second.status].sort()).toEqual([200, 409]);
  const rejected = first.status === 409 ? first : second;
  expect(await rejected.json()).toEqual({
    code: "sync-conflict",
    expectedSyncRevision: 0,
    currentSyncRevision: 1,
  });

  const winner = first.status === 200 ? mine.vault : theirs.vault;
  expect(JSON.parse(await readFile(vaultPath, "utf8"))).toEqual(winner);
  expect(JSON.parse(await readFile(path.join(userDataDir, "sync-state.json"), "utf8"))).toEqual({
    syncRevision: 1,
    authRevision: 0,
  });
  expect((await readdir(userDataDir)).sort()).toEqual([
    "paired-clients.json",
    "sync-state.json",
    "vault.json",
  ]);
});

it("拒绝认证修订回退的提交，避免掩盖之后的 PIN 失效通知", async () => {
  service = await start();
  const first = await putEnvelope(service, { ...baseEnvelope(), authRevision: 2 });
  expect(first.status).toBe(200);

  const regressed = await putEnvelope(service, {
    ...baseEnvelope(),
    syncRevision: 1,
    authRevision: 1,
  });
  expect(regressed.status).toBe(409);

  const readBack = await authorizedFetch(service, SYNC_SERVICE_PATHS.envelope);
  expect(await readBack.json()).toMatchObject({ syncRevision: 1, authRevision: 2 });
});

it("写入失败时上一份信封仍完整可读，且不留下临时文件", async () => {
  service = await start();
  const committed = await envelopeOf(await putEnvelope(service, baseEnvelope()));

  await chmod(userDataDir, 0o500);
  let status: number;
  try {
    status = (
      await putEnvelope(service, {
        ...committed,
        vault: { ...vault, recoveryQuestion: "无法写入的修改" },
      })
    ).status;
  } finally {
    await chmod(userDataDir, 0o700);
  }

  expect(status).toBe(500);
  const readBack = await authorizedFetch(service, SYNC_SERVICE_PATHS.envelope);
  expect(await readBack.json()).toEqual(committed);
  expect((await readdir(userDataDir)).sort()).toEqual([
    "paired-clients.json",
    "sync-state.json",
    "vault.json",
  ]);
});

it("WebSocket 事件流报告当前修订，并在提交后通知更新", async () => {
  service = await start();
  const socket = new WebSocket(
    `ws://127.0.0.1:${String(service.port)}${SYNC_SERVICE_PATHS.events}?token=${encodeURIComponent(token)}&${SYNC_WEBSOCKET_PROTOCOL_VERSION_PARAM}=${String(SYNC_PROTOCOL_VERSION)}`,
  );
  const ready = nextEvent(socket);
  await once(socket, "open");

  expect(await ready).toEqual({
    protocolVersion: SYNC_PROTOCOL_VERSION,
    type: "ready",
    syncRevision: 0,
    authRevision: 0,
  });

  const updated = nextEvent(socket);
  const written = await putEnvelope(service, { ...baseEnvelope(), authRevision: 1 });
  expect(written.status).toBe(200);

  expect(await updated).toEqual({
    protocolVersion: SYNC_PROTOCOL_VERSION,
    type: "envelope-updated",
    syncRevision: 1,
    authRevision: 1,
  });
  socket.close();
});

it("Desktop 锁定时仍能同步加密快照，且服务不持有任何解密入口", async () => {
  const vaultStorage = createFileVaultStorage(vaultPath);
  const host = createClientHost({ ...hostPorts(userDataDir), vaultStorage });
  await host.handle({ type: "hydrate" });
  expect((await host.handle({ type: "create-vault", input: onboarding })).ok).toBe(true);
  expect((await host.handle({ type: "lock" })).ok).toBe(true);

  service = await start();

  const current = await envelopeOf(await authorizedFetch(service, SYNC_SERVICE_PATHS.envelope));
  const encryptedPayload = {
    iv: "ZXh0ZW5zaW9uLWl2",
    ciphertext: "ZXh0ZW5zaW9uLWNpcGhlcnRleHQ",
  };
  const written = await putEnvelope(service, {
    ...current,
    vault: { ...current.vault, payload: encryptedPayload },
  });

  expect(written.status).toBe(200);
  const hydrated = await host.handle({ type: "hydrate" });
  if (!hydrated.ok) {
    throw new Error(hydrated.error);
  }
  const { state } = hydrated;
  expect(state.hasVault).toBe(true);
  expect(state.unlocked).toBe(false);
  expect(state.entries).toEqual([]);
  expect(JSON.parse(await readFile(vaultPath, "utf8")).payload).toEqual(encryptedPayload);
});

it("未配对、未知令牌和缺失令牌都无法读写同步资源", async () => {
  service = await start();

  for (const response of [
    await fetch(serviceUrl(service, SYNC_SERVICE_PATHS.envelope)),
    await fetch(serviceUrl(service, SYNC_SERVICE_PATHS.envelope), {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(baseEnvelope()),
    }),
    await fetch(serviceUrl(service, SYNC_SERVICE_PATHS.envelope), {
      headers: { authorization: "Bearer unknown-token" },
    }),
    await fetch(serviceUrl(service, SYNC_SERVICE_PATHS.envelope), {
      headers: { origin: "chrome-extension://authorized-looking-origin" },
    }),
  ]) {
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ code: "not-paired" });
  }

  const unauthenticatedSocket = new WebSocket(
    `ws://127.0.0.1:${String(service.port)}${SYNC_SERVICE_PATHS.events}?${SYNC_WEBSOCKET_PROTOCOL_VERSION_PARAM}=${String(SYNC_PROTOCOL_VERSION)}`,
  );
  await expect(once(unauthenticatedSocket, "error")).resolves.toBeDefined();
});

it("拒绝未声明当前协议版本的 HTTP 与 WebSocket 客户端", async () => {
  service = await start();

  const response = await fetch(serviceUrl(service, SYNC_SERVICE_PATHS.envelope), {
    headers: { authorization: `Bearer ${token}` },
  });
  expect(response.status).toBe(426);
  expect(await response.json()).toEqual({
    code: "protocol-incompatible",
    supportedProtocolVersion: SYNC_PROTOCOL_VERSION,
    receivedProtocolVersion: 0,
  });

  const socket = new WebSocket(
    `ws://127.0.0.1:${String(service.port)}${SYNC_SERVICE_PATHS.events}?token=${encodeURIComponent(token)}`,
  );
  await expect(once(socket, "error")).resolves.toBeDefined();
});

it("单次配对码通过 HTTP 换取独立令牌，重复使用被拒绝", async () => {
  service = await start();
  const code = pairing.createCode();
  if (!code.ok) {
    throw new Error(code.error.code);
  }

  const paired = await fetch(serviceUrl(service, SYNC_SERVICE_PATHS.pairing), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: code.code.value, clientName: "工作资料" }),
  });
  expect(paired.status).toBe(201);
  const client = syncPairingResultSchema.parse(await paired.json());
  expect(client).toMatchObject({ clientName: "工作资料" });
  expect(client.token).not.toBe(token);

  const read = await fetch(serviceUrl(service, SYNC_SERVICE_PATHS.envelope), {
    headers: {
      authorization: `Bearer ${client.token}`,
      [SYNC_PROTOCOL_VERSION_HEADER]: String(SYNC_PROTOCOL_VERSION),
    },
  });
  expect(read.status).toBe(204);

  const replay = await fetch(serviceUrl(service, SYNC_SERVICE_PATHS.pairing), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: code.code.value, clientName: "其他扩展" }),
  });
  expect(replay.status).toBe(401);
  expect(await replay.json()).toEqual({ code: "pairing-code-used" });
});

it("配对请求不接受 PIN、恢复答案或未知字段", async () => {
  service = await start();
  const code = pairing.createCode();
  if (!code.ok) {
    throw new Error(code.error.code);
  }

  for (const body of [
    { code: code.code.value, pin: "123456" },
    { code: code.code.value, recoveryAnswer: "Mochi the cat" },
    { code: code.code.value, clientName: 42 },
    { clientName: "缺少配对码" },
  ]) {
    const response = await fetch(serviceUrl(service, SYNC_SERVICE_PATHS.pairing), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ code: "pairing-request-invalid" });
  }
});

it("配对凭据文件损坏时同步服务拒绝启动，不会退化为未认证服务", async () => {
  const credentialsPath = path.join(userDataDir, "paired-clients.json");
  await writeFile(credentialsPath, "{broken", "utf8");
  const credentials: ClientCredentialStore = createFileClientCredentialStore(
    credentialsPath,
    createTestProtector(),
  );
  const serialize = createSerialQueue();
  const storage = createFileEnvelopeStorage(
    createFileVaultStorage(vaultPath),
    path.join(userDataDir, "sync-state.json"),
  );

  await expect(
    startSyncService({
      storage,
      credentials,
      pairing: createPairingManager({ credentials }),
      migrations: createMigrationManager({
        storage,
        serialize,
        retainVault: (vault) =>
          writeFileAtomic(
            path.join(userDataDir, "vault.before-migration.json"),
            JSON.stringify(vault),
          ),
      }),
      serialize,
      port: 0,
    }),
  ).rejects.toThrow("配对凭据文件已损坏");
});

it("服务重启后保留同步修订，旧修订继续冲突", async () => {
  service = await start();
  const base = baseEnvelope();
  expect((await putEnvelope(service, base)).status).toBe(200);
  await service.stop();
  service = undefined;

  service = await start();
  const current = await envelopeOf(await authorizedFetch(service, SYNC_SERVICE_PATHS.envelope));
  expect(current.syncRevision).toBe(1);

  const stale = await putEnvelope(service, base);
  expect(stale.status).toBe(409);

  const next = await putEnvelope(service, { ...current, vault: { ...vault, masterFailCount: 1 } });
  expect(next.status).toBe(200);
  expect(await envelopeOf(next)).toMatchObject({ syncRevision: 2, vault: { masterFailCount: 1 } });
});
