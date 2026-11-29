import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import { createFileVaultStorage } from "@/main/vault-storage";

import type { PersistedVault } from "@stay-key/core";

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

let userDataDir: string;
let vaultFile: string;

beforeEach(async () => {
  userDataDir = await mkdtemp(path.join(tmpdir(), "stay-key-vault-"));
  vaultFile = path.join(userDataDir, "vault.json");
});

afterEach(async () => {
  await rm(userDataDir, { recursive: true, force: true });
});

it("写入保险库后，重启的 Desktop 仍读到同一份加密对象", async () => {
  await createFileVaultStorage(vaultFile).write(vault);

  const reopened = createFileVaultStorage(vaultFile);

  expect(await reopened.read()).toEqual(vault);
  expect(JSON.parse(await readFile(vaultFile, "utf8"))).toEqual(vault);
});

it("首次运行没有保险库文件时报告保险库不存在", async () => {
  expect(await createFileVaultStorage(vaultFile).read()).toBeUndefined();
});

it("损坏的保险库文件显式失败，不被当成空保险库", async () => {
  for (const contents of [
    '{"version":1,"masterSalt":',
    "{}",
    JSON.stringify({ ...vault, version: 2 }),
    JSON.stringify({ ...vault, wrappedDekByMaster: { iv: "WzzggtxJ5wVZ+5cx" } }),
    JSON.stringify({ ...vault, settings: { idleLockMs: "120000" } }),
  ]) {
    await writeFile(vaultFile, contents, "utf8");

    await expect(createFileVaultStorage(vaultFile).read()).rejects.toThrow(
      "保险库文件已损坏，无法读取。",
    );
  }
});
it("替换保险库时读到的仍是完整对象，且不留下临时文件", async () => {
  const storage = createFileVaultStorage(vaultFile);
  await storage.write(vault);
  const bulky: PersistedVault = {
    ...vault,
    payload: { ...vault.payload, ciphertext: "A".repeat(8_000_000) },
  };

  let writing = true;
  const pending = storage.write(bulky).finally(() => {
    writing = false;
  });
  const observed: (string | undefined)[] = [];
  while (writing && observed.length < 200) {
    observed.push((await storage.read())?.payload.ciphertext);
  }
  await pending;

  expect(observed.length).toBeGreaterThan(0);
  for (const ciphertext of observed) {
    expect([vault.payload.ciphertext, bulky.payload.ciphertext]).toContain(ciphertext);
  }
  expect(await storage.read()).toEqual(bulky);
  expect(await readdir(userDataDir)).toEqual(["vault.json"]);
});

it("并发写入后保险库仍是其中一份完整对象", async () => {
  const storage = createFileVaultStorage(vaultFile);
  const first: PersistedVault = {
    ...vault,
    payload: { ...vault.payload, ciphertext: "A".repeat(2_000_000) },
  };
  const second: PersistedVault = {
    ...vault,
    payload: { ...vault.payload, ciphertext: "B".repeat(3_000_000) },
  };

  await Promise.all([storage.write(first), storage.write(second)]);

  expect([first, second]).toContainEqual(await storage.read());
  expect(await readdir(userDataDir)).toEqual(["vault.json"]);
});

it("清空后报告保险库不存在，且目录里没有残留文件", async () => {
  const storage = createFileVaultStorage(vaultFile);
  await storage.write(vault);

  await storage.clear();

  expect(await storage.read()).toBeUndefined();
  expect(await readdir(userDataDir)).toEqual([]);
});

it("写入失败时原保险库完好无损，且不留临时文件", async () => {
  const storage = createFileVaultStorage(vaultFile);
  await storage.write(vault);
  const replacement: PersistedVault = { ...vault, recoveryQuestion: "另一个问题" };

  await chmod(userDataDir, 0o500);
  try {
    await expect(storage.write(replacement)).rejects.toThrow();
  } finally {
    await chmod(userDataDir, 0o700);
  }

  expect(await storage.read()).toEqual(vault);
  expect(await readdir(userDataDir)).toEqual(["vault.json"]);
});
