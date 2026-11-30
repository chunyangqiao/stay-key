import { chmod, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";
import { WebSocket } from "ws";

import { SYNC_PROTOCOL_VERSION, SYNC_SERVICE_PATHS, parseSyncEnvelope } from "@stay-key/protocol";
import { createClientHost } from "@/main/client-host";
import { createFileEnvelopeStorage } from "@/main/envelope-storage";
import { startSyncService } from "@/main/sync-service";
import { createFileVaultStorage } from "@/main/vault-storage";

import { hostPorts, onboarding } from "./helpers";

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

beforeEach(async () => {
  userDataDir = await mkdtemp(path.join(tmpdir(), "stay-key-sync-"));
  vaultPath = path.join(userDataDir, "vault.json");
});

afterEach(async () => {
  await service?.stop();
  service = undefined;
  await rm(userDataDir, { recursive: true, force: true });
});

function start(): Promise<SyncService> {
  return startSyncService({
    storage: createFileEnvelopeStorage(
      createFileVaultStorage(vaultPath),
      path.join(userDataDir, "sync-state.json"),
    ),
    port: 0,
  });
}

function serviceUrl(service: SyncService, pathname: string): string {
  return `http://127.0.0.1:${String(service.port)}${pathname}`;
}

function putEnvelope(service: SyncService, body: unknown): Promise<Response> {
  return fetch(serviceUrl(service, SYNC_SERVICE_PATHS.envelope), {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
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

it("握手只在回环地址返回同步协议版本", async () => {
  service = await start();

  expect(service.host).toBe("127.0.0.1");
  const response = await fetch(serviceUrl(service, SYNC_SERVICE_PATHS.health));

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ protocolVersion: SYNC_PROTOCOL_VERSION });
});

it("读取返回加密信封，提交后提升同步修订并以原子替换保存", async () => {
  service = await start();
  const empty = await fetch(serviceUrl(service, SYNC_SERVICE_PATHS.envelope));
  expect(empty.status).toBe(204);

  const submitted = baseEnvelope();
  const written = await putEnvelope(service, submitted);
  expect(written.status).toBe(200);
  const committed = await written.json();
  expect(committed).toEqual({ ...submitted, syncRevision: 1 });

  const readBack = await fetch(serviceUrl(service, SYNC_SERVICE_PATHS.envelope));
  expect(readBack.status).toBe(200);
  expect(await readBack.json()).toEqual(committed);
  expect(JSON.parse(await readFile(vaultPath, "utf8"))).toEqual(vault);
  expect((await readdir(userDataDir)).sort()).toEqual(["sync-state.json", "vault.json"]);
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

  const readBack = await fetch(serviceUrl(service, SYNC_SERVICE_PATHS.envelope));
  expect(await readBack.json()).toEqual(committed);

  const wrongProtocol = await putEnvelope(service, { ...committed, protocolVersion: 2 });
  expect(wrongProtocol.status).toBe(426);
  expect(await wrongProtocol.json()).toEqual({
    code: "protocol-incompatible",
    supportedProtocolVersion: 1,
    receivedProtocolVersion: 2,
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

  const readBack = await fetch(serviceUrl(service, SYNC_SERVICE_PATHS.envelope));
  expect(await readBack.json()).toMatchObject({ syncRevision: 1, vault });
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
  const readBack = await fetch(serviceUrl(service, SYNC_SERVICE_PATHS.envelope));
  expect(await readBack.json()).toEqual(committed);
  expect((await readdir(userDataDir)).sort()).toEqual(["sync-state.json", "vault.json"]);
});

it("WebSocket 事件流报告当前修订，并在提交后通知更新", async () => {
  service = await start();
  const socket = new WebSocket(
    `ws://127.0.0.1:${String(service.port)}${SYNC_SERVICE_PATHS.events}`,
  );
  const ready = nextEvent(socket);
  await once(socket, "open");

  expect(await ready).toEqual({ type: "ready", syncRevision: 0, authRevision: 0 });

  const updated = nextEvent(socket);
  const written = await putEnvelope(service, { ...baseEnvelope(), authRevision: 1 });
  expect(written.status).toBe(200);

  expect(await updated).toEqual({ type: "envelope-updated", syncRevision: 1, authRevision: 1 });
  socket.close();
});

it("Desktop 锁定时仍能同步加密快照，且服务不持有任何解密入口", async () => {
  const vaultStorage = createFileVaultStorage(vaultPath);
  const host = createClientHost({ ...hostPorts(userDataDir), vaultStorage });
  await host.handle({ type: "hydrate" });
  expect((await host.handle({ type: "create-vault", input: onboarding })).ok).toBe(true);
  expect((await host.handle({ type: "lock" })).ok).toBe(true);

  service = await startSyncService({
    storage: createFileEnvelopeStorage(vaultStorage, path.join(userDataDir, "sync-state.json")),
    port: 0,
  });

  const current = await envelopeOf(await fetch(serviceUrl(service, SYNC_SERVICE_PATHS.envelope)));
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

it("服务重启后保留同步修订，旧修订继续冲突", async () => {
  service = await start();
  const base = baseEnvelope();
  expect((await putEnvelope(service, base)).status).toBe(200);
  await service.stop();
  service = undefined;

  service = await start();
  const current = await envelopeOf(await fetch(serviceUrl(service, SYNC_SERVICE_PATHS.envelope)));
  expect(current.syncRevision).toBe(1);

  const stale = await putEnvelope(service, base);
  expect(stale.status).toBe(409);

  const next = await putEnvelope(service, { ...current, vault: { ...vault, masterFailCount: 1 } });
  expect(next.status).toBe(200);
  expect(await envelopeOf(next)).toMatchObject({ syncRevision: 2, vault: { masterFailCount: 1 } });
});
