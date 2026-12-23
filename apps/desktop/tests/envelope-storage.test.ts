import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { SYNC_PROTOCOL_VERSION } from "@stay-key/protocol";
import { afterEach, beforeEach, expect, it } from "vitest";

import { createFileEnvelopeStorage } from "@/main/envelope-storage";
import { createFileVaultStorage } from "@/main/vault-storage";

import type { EnvelopeStorage } from "@/main/envelope-storage";
import type { PersistedVault, VaultStorage } from "@stay-key/core";
import type { SyncEnvelope } from "@stay-key/protocol";

const vault: PersistedVault = {
  version: 1,
  masterSalt: "master-salt",
  recoverySalt: "recovery-salt",
  recoveryQuestion: "First pet",
  wrappedDekByMaster: { iv: "master-iv", ciphertext: "master-ciphertext" },
  wrappedDekByRecovery: { iv: "recovery-iv", ciphertext: "recovery-ciphertext" },
  payload: { iv: "payload-iv", ciphertext: "payload-ciphertext" },
  masterFailCount: 0,
  recoveryFailCount: 0,
  settings: { idleLockMs: 120_000, clipboardClearMs: 30_000 },
};

let dir: string;
let statePath: string;
let storage: EnvelopeStorage;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "stay-key-envelope-"));
  statePath = path.join(dir, "sync-state.json");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function envelope(syncRevision: number, nextVault = vault): SyncEnvelope {
  return {
    protocolVersion: SYNC_PROTOCOL_VERSION,
    syncRevision,
    authRevision: 1,
    vault: nextVault,
  };
}

it("starts empty only when both the vault and sync state are absent", async () => {
  storage = createFileEnvelopeStorage(
    createFileVaultStorage(path.join(dir, "vault.json")),
    statePath,
  );

  await expect(storage.read()).resolves.toBeUndefined();
  await expect(storage.readState()).resolves.toEqual({
    syncRevision: 0,
    authRevision: 0,
    reset: false,
  });
});

it("refuses to expose or overwrite an existing vault without sync state", async () => {
  const fileStorage = createFileVaultStorage(path.join(dir, "vault.json"));
  await fileStorage.write(vault);
  storage = createFileEnvelopeStorage(fileStorage, statePath);

  await expect(storage.read()).rejects.toThrow("同步状态文件缺失，无法读取已有保险库。");
  await expect(storage.readState()).rejects.toThrow("同步状态文件缺失，无法读取已有保险库。");
  await expect(storage.write(envelope(1))).rejects.toThrow(
    "同步状态文件缺失，无法读取已有保险库。",
  );
  await expect(fileStorage.read()).resolves.toEqual(vault);
});

it("recovers a committed revision and vault after the vault write fails", async () => {
  const fileStorage = createFileVaultStorage(path.join(dir, "vault.json"));
  let failNextWrite = false;
  const failingStorage: VaultStorage = {
    read: fileStorage.read,
    clear: fileStorage.clear,
    async write(next) {
      if (failNextWrite) {
        failNextWrite = false;
        throw new Error("vault write failed");
      }
      await fileStorage.write(next);
    },
  };
  storage = createFileEnvelopeStorage(failingStorage, statePath);
  await storage.write(envelope(1));

  failNextWrite = true;
  await expect(storage.write(envelope(2))).rejects.toThrow("vault write failed");
  await expect(readFile(`${statePath}.transaction`, "utf8")).resolves.toContain('"syncRevision":2');

  await expect(storage.read()).resolves.toEqual(envelope(2));
  await expect(storage.readState()).resolves.toEqual({
    syncRevision: 2,
    authRevision: 1,
    reset: false,
  });
  await expect(readFile(`${statePath}.transaction`, "utf8")).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it("recovers a whole-vault reset after clearing the vault fails", async () => {
  const fileStorage = createFileVaultStorage(path.join(dir, "vault.json"));
  let failNextClear = false;
  const failingStorage: VaultStorage = {
    read: fileStorage.read,
    write: fileStorage.write,
    async clear() {
      if (failNextClear) {
        failNextClear = false;
        throw new Error("vault clear failed");
      }
      await fileStorage.clear();
    },
  };
  storage = createFileEnvelopeStorage(failingStorage, statePath);
  await storage.write(envelope(1));

  failNextClear = true;
  await expect(storage.reset()).rejects.toThrow("vault clear failed");
  await expect(storage.readState()).resolves.toEqual({
    syncRevision: 2,
    authRevision: 2,
    reset: true,
    lastResetRevision: 2,
    lastResetAuthRevision: 2,
  });
  await expect(storage.read()).resolves.toBeUndefined();
});

it("preserves the last reset revision when a replacement vault is written", async () => {
  storage = createFileEnvelopeStorage(
    createFileVaultStorage(path.join(dir, "vault.json")),
    statePath,
  );
  await storage.write(envelope(1));
  await storage.reset();
  await storage.write({ ...envelope(3), authRevision: 2 });

  await expect(storage.readState()).resolves.toEqual({
    syncRevision: 3,
    authRevision: 2,
    reset: false,
    lastResetRevision: 2,
    lastResetAuthRevision: 2,
  });
});

it("retains every counter operation id for idempotent replay", async () => {
  storage = createFileEnvelopeStorage(
    createFileVaultStorage(path.join(dir, "vault.json")),
    statePath,
  );
  for (let index = 0; index < 33; index += 1) {
    await storage.recordCounterOperation(`operation-${String(index)}`);
  }

  expect((await storage.readState()).counterOperationIds).toHaveLength(33);
  await storage.recordCounterOperation("operation-0");
  expect((await storage.readState()).counterOperationIds).toHaveLength(33);
});

it("preserves counter operation ids across a whole-vault reset", async () => {
  storage = createFileEnvelopeStorage(
    createFileVaultStorage(path.join(dir, "vault.json")),
    statePath,
  );
  await storage.recordCounterOperation("operation-1");
  await storage.reset();
  await storage.write(envelope(3));

  expect((await storage.readState()).counterOperationIds).toEqual(["operation-1"]);
});
