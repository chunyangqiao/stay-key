import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { createSerialQueue } from "@stay-key/core";
import { SYNC_PROTOCOL_VERSION } from "@stay-key/protocol";
import { afterEach, beforeEach, expect, it } from "vitest";

import { writeFileAtomic } from "@/main/atomic-file";
import { createFileEnvelopeStorage } from "@/main/envelope-storage";
import { clearMigrationArchives, createMigrationManager } from "@/main/migration";
import { createFileVaultStorage } from "@/main/vault-storage";

import type { EnvelopeStorage } from "@/main/envelope-storage";
import type { MigrationManager } from "@/main/migration";
import type { PersistedVault } from "@stay-key/core";
import type { SyncEnvelope } from "@stay-key/protocol";

const desktopVault: PersistedVault = {
  version: 1,
  masterSalt: "CkHRjvWwJzPM332ibt6JjQ==",
  recoverySalt: "UdzQoy0CT/F/mPBJb0U54A==",
  recoveryQuestion: "桌面端问题",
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
    ciphertext:
      "SregadPpePiydyXwlbZTiUs2Wkf1koAefdPuK2oCAzKba9Agu8QEd4ZGSaCE7GcLAPIqEHcoAJ2AuyitaOmrZ/61yhG0MnXv3jDZuRtEb+z8bMUmwn/gSROqM2fJyMnw4oXkJhfrKuEUhE7Hwxddo2MjxPT+QoQ/y6mcn6Y8U8+MTMEEbvVwiLRKx6t2M06jmQW+RJv/ukxOIVKLesYEKQjKAKRMQR7VBHMt",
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

const extensionVault: PersistedVault = {
  ...desktopVault,
  recoveryQuestion: "扩展端问题",
  masterSalt: "AAAAAAAAAAAAAAAAAAAAAA==",
  recoverySalt: "AAAAAAAAAAAAAAAAAAAAAA==",
};

let dir: string;
let vaultPath: string;
let statePath: string;
let archivePath: string;
let storage: EnvelopeStorage;
let migrations: MigrationManager;
let serialize: ReturnType<typeof createSerialQueue>;
let counter: number;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "stay-key-migration-"));
  vaultPath = path.join(dir, "vault.json");
  statePath = path.join(dir, "sync-state.json");
  archivePath = path.join(dir, "vault.before-migration-m-1.json");
  serialize = createSerialQueue();
  storage = createFileEnvelopeStorage(createFileVaultStorage(vaultPath), statePath);
  counter = 0;
  migrations = createMigrationManager({
    storage,
    serialize,
    retainVault: (vault) => writeFileAtomic(archivePath, JSON.stringify(vault)),
    createId: () => `m-${String(++counter)}`,
    now: () => 1_000,
  });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function seedDesktop(vault: PersistedVault, syncRevision = 4, authRevision = 2) {
  const envelope: SyncEnvelope = {
    protocolVersion: SYNC_PROTOCOL_VERSION,
    syncRevision,
    authRevision,
    vault,
  };
  await storage.write(envelope);
}

function stage(vault: PersistedVault, clientId = "client-1") {
  return migrations.stage({ clientId, clientName: "Chrome 扩展", vault }, () => true);
}

it("stages a complete encrypted vault without changing the authoritative files", async () => {
  const staged = await stage(extensionVault);
  expect(staged).toEqual({ ok: true, migrationId: "m-1" });
  expect(migrations.snapshot()).toEqual({
    migrationId: "m-1",
    clientName: "Chrome 扩展",
    receivedAt: 1_000,
  });
  expect(migrations.status("m-1")).toEqual({ status: "pending" });
  expect(await storage.read()).toBeUndefined();
  await expect(readFile(vaultPath, "utf8")).rejects.toThrow();
  await expect(readFile(archivePath, "utf8")).rejects.toThrow();
});

it("adopts the staged vault only after confirmation and archives the replaced vault", async () => {
  await seedDesktop(desktopVault);

  await stage(extensionVault);
  expect(await storage.read()).toMatchObject({ syncRevision: 4, vault: desktopVault });

  const resolved = await migrations.resolve("adopt-extension", () => true);
  expect(resolved).toMatchObject({
    ok: true,
    status: {
      status: "committed",
      source: "extension",
      syncRevision: 5,
      authRevision: 3,
    },
  });
  expect(migrations.status("m-1")).toMatchObject({ status: "committed", source: "extension" });
  expect(migrations.snapshot()).toBeUndefined();
  expect(await storage.read()).toMatchObject({
    syncRevision: 5,
    authRevision: 3,
    vault: extensionVault,
  });
  expect(JSON.parse(await readFile(archivePath, "utf8"))).toEqual(desktopVault);
});

it("keeps the desktop vault when the user chooses it and leaves the extension copy untouched", async () => {
  await seedDesktop(desktopVault);
  await stage(extensionVault);

  const resolved = await migrations.resolve("keep-desktop", () => true);
  expect(resolved).toMatchObject({
    ok: true,
    status: { status: "committed", source: "desktop", syncRevision: 4, authRevision: 2 },
  });
  expect(await storage.read()).toMatchObject({ syncRevision: 4, vault: desktopVault });
  await expect(readFile(archivePath, "utf8")).rejects.toThrow();
});

it("cancels a staged migration without touching either vault", async () => {
  await seedDesktop(desktopVault);
  await stage(extensionVault);

  expect(await migrations.resolve("cancel", () => true)).toMatchObject({
    ok: true,
    status: { status: "cancelled" },
  });
  expect(await storage.read()).toMatchObject({ syncRevision: 4, vault: desktopVault });
  expect(migrations.status("m-1")).toEqual({ status: "cancelled" });
  await expect(readFile(archivePath, "utf8")).rejects.toThrow();
});

it("rejects a migration queued behind a whole-vault reset", async () => {
  let release = () => {};
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const resetBarrier = serialize(async () => {
    await blocked;
  });
  const staging = stage(extensionVault);

  expect(migrations.cancelPending()).toBe(false);
  release();
  await resetBarrier;

  expect(await staging).toEqual({ ok: false, error: { code: "migration-busy" } });
  expect(migrations.snapshot()).toBeUndefined();
});

it("rejects a corrupted encrypted vault before it can be confirmed", async () => {
  const corrupted = structuredClone(extensionVault);
  corrupted.payload.ciphertext = "not base64!";

  expect(await stage(corrupted)).toEqual({
    ok: false,
    error: {
      code: "vault-integrity-invalid",
      issues: [{ path: "payload.ciphertext", kind: "invalid-base64" }],
    },
  });
  expect(migrations.snapshot()).toBeUndefined();
  expect(migrations.status("m-1")).toBeUndefined();
});

it("allows one pending migration and lets the same client replace its own request", async () => {
  expect((await stage(extensionVault, "client-1")).ok).toBe(true);
  expect(await stage(extensionVault, "client-2")).toEqual({
    ok: false,
    error: { code: "migration-busy" },
  });
  expect(await stage(desktopVault, "client-1")).toEqual({ ok: true, migrationId: "m-2" });
  expect(migrations.status("m-1")).toBeUndefined();
  expect(migrations.status("m-2")).toEqual({ status: "pending" });
});

it("refuses to keep an empty desktop vault as the authoritative source", async () => {
  await stage(extensionVault);

  expect(await migrations.resolve("keep-desktop", () => true)).toEqual({
    ok: false,
    error: { code: "migration-decision-invalid" },
  });
  expect(migrations.status("m-1")).toEqual({ status: "pending" });
  expect(await storage.read()).toBeUndefined();
});

it("rechecks authorization before committing a staged vault", async () => {
  await seedDesktop(desktopVault);
  let authorized = true;
  const discarded: string[] = [];
  let releaseRetain = () => {};
  let markRetainStarted = () => {};
  const retained = new Promise<void>((resolve) => {
    releaseRetain = resolve;
  });
  const retainStarted = new Promise<void>((resolve) => {
    markRetainStarted = resolve;
  });
  const migrations = createMigrationManager({
    storage,
    serialize,
    retainVault: async () => {
      markRetainStarted();
      await retained;
    },
    discardRetainedVault: async (migrationId) => {
      discarded.push(migrationId);
    },
    createId: () => `m-${String(++counter)}`,
    now: () => 1_000,
  });
  await migrations.stage(
    { clientId: "client-1", clientName: "Chrome 扩展", vault: extensionVault },
    () => true,
  );

  const resolving = migrations.resolve("adopt-extension", () => authorized);
  await retainStarted;
  authorized = false;
  releaseRetain();

  expect(await resolving).toEqual({ ok: false, error: { code: "not-paired" } });
  expect(await storage.read()).toMatchObject({ syncRevision: 4, vault: desktopVault });
  expect(migrations.snapshot()).toBeDefined();
  expect(migrations.status("m-1")).toEqual({ status: "pending" });
  expect(discarded).toEqual(["m-1"]);
});

it("removes migration archives without deleting unrelated files", async () => {
  await writeFileAtomic(path.join(dir, "vault.before-migration-m-1.json"), "archived");
  await writeFileAtomic(path.join(dir, "vault.before-migration-m-2.json.tmp"), "temporary");
  await writeFileAtomic(path.join(dir, "vault.json"), "authoritative");

  await clearMigrationArchives(dir);

  expect((await readdir(dir)).sort()).toEqual(["vault.json"]);
});
