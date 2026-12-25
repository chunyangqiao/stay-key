import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { PAIRING_CODE_TTL_MS, isPairingCode, normalizePairingCode } from "@stay-key/protocol";
import { afterEach, beforeEach, expect, it } from "vitest";

import { createFileClientCredentialStore } from "@/main/client-credentials";
import { createPairingManager } from "@/main/pairing";

import { createTestProtector } from "./helpers";

import type { ClientCredentialStore } from "@/main/client-credentials";

let userDataDir: string;
let credentialsPath: string;

beforeEach(async () => {
  userDataDir = await mkdtemp(path.join(tmpdir(), "stay-key-pairing-"));
  credentialsPath = path.join(userDataDir, "paired-clients.json");
});

afterEach(async () => {
  await rm(userDataDir, { recursive: true, force: true });
});

function setup(options: { available?: boolean; now?: () => number; code?: () => string } = {}) {
  let sequence = 0;
  const credentials = createFileClientCredentialStore(
    credentialsPath,
    createTestProtector(options.available ?? true),
  );
  const pairing = createPairingManager({
    credentials,
    now: options.now,
    createId: () => `client-${String((sequence += 1))}`,
    createToken: () => `token-${String((sequence += 1))}`,
    createCode: options.code,
  });
  return { credentials, pairing };
}

async function pairedSetup(available = true, now?: () => number) {
  const runtime = setup({ available, now });
  const code = runtime.pairing.createCode();
  if (!code.ok) {
    throw new Error(code.error.code);
  }
  const redeemed = await runtime.pairing.redeem(code.code.value, "工作资料");
  if (!redeemed.ok) {
    throw new Error(redeemed.error.code);
  }
  return { ...runtime, code: code.code, client: redeemed.client };
}

it("生成短时、单次且与 PIN 无关的配对码", () => {
  let clock = 1_000_000;
  const { pairing } = setup({ now: () => clock });
  const created = pairing.createCode();

  if (!created.ok) {
    throw new Error(created.error.code);
  }
  expect(isPairingCode(created.code.value)).toBe(true);
  expect(created.code.value).toHaveLength(8);
  expect(created.code.expiresAt).toBe(clock + 300_000);

  clock += 1;
  expect(pairing.snapshot()).toMatchObject({
    credentialStorageAvailable: true,
    code: { value: created.code.value, expiresAt: created.code.expiresAt },
    clients: [],
  });
});

it("配对码兑换为独立客户端令牌，重放同一配对码不会再次授权", async () => {
  const { pairing, client, code } = await pairedSetup();

  expect(client).toMatchObject({ clientName: "工作资料" });
  expect(pairing.snapshot()).toMatchObject({
    code: undefined,
    clients: [{ clientId: client.clientId, clientName: "工作资料", pairedAt: client.pairedAt }],
  });

  expect(await pairing.redeem(normalizePairingCode(code.value), "另一个扩展")).toEqual({
    ok: false,
    error: { code: "pairing-code-used" },
  });
  expect(pairing.snapshot().clients).toHaveLength(1);
});

it("过期的配对码不会授权", async () => {
  let clock = 5_000;
  const { pairing } = setup({ now: () => clock, code: () => "ABCD2345" });
  const created = pairing.createCode();
  if (!created.ok) {
    throw new Error(created.error.code);
  }

  clock += PAIRING_CODE_TTL_MS;
  expect(await pairing.redeem("ABCD-2345", "过期的扩展")).toEqual({
    ok: false,
    error: { code: "pairing-code-expired" },
  });
  expect(pairing.snapshot().clients).toEqual([]);
});

it("错误、未知和已清除的配对码都不会授权", async () => {
  const { pairing } = setup({ code: () => "ABCD2345" });
  const created = pairing.createCode();
  if (!created.ok) {
    throw new Error(created.error.code);
  }

  for (const code of ["123456", "ZZZZ9999", "ABCD"]) {
    expect(await pairing.redeem(code, "猜测的扩展")).toEqual({
      ok: false,
      error: { code: "pairing-code-invalid" },
    });
  }

  pairing.clearCode();
  expect(await pairing.redeem("ABCD2345", "猜测的扩展")).toEqual({
    ok: false,
    error: { code: "pairing-code-invalid" },
  });
  expect(pairing.snapshot().clients).toEqual([]);
});

it("连续猜错达到上限后当前配对码失效", async () => {
  const { pairing } = setup({ code: () => "ABCD2345" });
  const created = pairing.createCode();
  if (!created.ok) {
    throw new Error(created.error.code);
  }

  for (let attempt = 0; attempt < 5; attempt += 1) {
    expect(await pairing.redeem("ZZZZ9999", "猜测的扩展")).toEqual({
      ok: false,
      error: { code: "pairing-code-invalid" },
    });
  }
  expect(await pairing.redeem("ABCD2345", "猜测的扩展")).toEqual({
    ok: false,
    error: { code: "pairing-code-invalid" },
  });
});

it("凭据通过系统保护加密保存，重启后仍能识别已配对客户端", async () => {
  const { credentials, client } = await pairedSetup();

  const stored = await readFile(credentialsPath, "utf8");
  expect(stored).not.toContain(client.token);
  expect(stored).not.toContain("工作资料");
  expect(credentials.find(client.token)).toMatchObject({
    clientId: client.clientId,
    clientName: "工作资料",
  });
  expect(credentials.find("unknown-token")).toBeUndefined();

  const restarted: ClientCredentialStore = createFileClientCredentialStore(
    credentialsPath,
    createTestProtector(),
  );
  await restarted.init();
  expect(restarted.list()).toEqual([
    { clientId: client.clientId, clientName: "工作资料", pairedAt: client.pairedAt },
  ]);
  expect(restarted.find(client.token)?.token).toBe(client.token);
});

it("系统凭据存储不可用时阻止生成和兑换配对码", async () => {
  const { pairing } = setup({ available: false });

  expect(pairing.createCode()).toEqual({
    ok: false,
    error: { code: "pairing-unavailable" },
  });
  expect(pairing.snapshot()).toMatchObject({
    serviceAvailable: true,
    credentialStorageAvailable: false,
    clients: [],
  });
  expect(await pairing.redeem("ABCD2345", "无法保护的扩展")).toEqual({
    ok: false,
    error: { code: "pairing-unavailable" },
  });
  await expect(readFile(credentialsPath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
});

it("同步服务不可用时清空待用配对码并阻止生成新码", () => {
  const { pairing } = setup({ code: () => "ABCD2345" });
  expect(pairing.createCode()).toMatchObject({ ok: true });

  pairing.setServiceAvailable(false);

  expect(pairing.snapshot()).toMatchObject({ serviceAvailable: false, code: undefined });
  expect(pairing.createCode()).toEqual({
    ok: false,
    error: { code: "pairing-unavailable" },
  });
});

it("相同同步修订也会刷新最近同步时间", async () => {
  let clock = 1_000;
  const { pairing, credentials, client } = await pairedSetup(true, () => clock);

  pairing.setSyncRevision(3);
  pairing.recordSync(client.clientId, 3);
  await credentials.waitForWrites();
  expect(credentials.list()[0]?.lastSyncedAt).toBe(1_000);

  clock = 2_000;
  pairing.recordSync(client.clientId, 3);
  await credentials.waitForWrites();

  expect(credentials.list()[0]?.lastSyncedAt).toBe(2_000);
  expect(pairing.snapshot().clients[0]?.syncStatus).toBe("up-to-date");
});

it("损坏的配对凭据文件拒绝读取，不会被当作没有已配对客户端", async () => {
  await writeFile(credentialsPath, "{not-json", "utf8");
  const credentials = createFileClientCredentialStore(credentialsPath, createTestProtector());

  await expect(credentials.init()).rejects.toThrow("配对凭据文件已损坏");
  expect(credentials.list()).toEqual([]);
  expect(credentials.find("token-1")).toBeUndefined();
});
