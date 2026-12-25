import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { createSerialQueue, vaultFingerprint } from "@stay-key/core";
import {
  SYNC_PROTOCOL_VERSION,
  SYNC_PROTOCOL_VERSION_HEADER,
  SYNC_SERVICE_PATHS,
  SYNC_WEBSOCKET_PROTOCOL_VERSION_PARAM,
  syncMigrationStatusPath,
} from "@stay-key/protocol";
import { afterEach, beforeEach, expect, it } from "vitest";
import { WebSocket } from "ws";

import { writeFileAtomic } from "@/main/atomic-file";
import { createFileClientCredentialStore } from "@/main/client-credentials";
import { createFileEnvelopeStorage } from "@/main/envelope-storage";
import { createMigrationManager } from "@/main/migration";
import { createPairingManager } from "@/main/pairing";
import { startSyncService } from "@/main/sync-service";
import { createFileVaultStorage } from "@/main/vault-storage";

import { createTestProtector } from "./helpers";

import type { EnvelopeStorage } from "@/main/envelope-storage";
import type { MigrationManager } from "@/main/migration";
import type { PairingManager } from "@/main/pairing";
import type { SyncService } from "@/main/sync-service";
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

let dir: string;
let service: SyncService | undefined;
let migrations: MigrationManager;
let pairing: PairingManager;
let token: string;
let storage: EnvelopeStorage;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "stay-key-sync-migration-"));
});

afterEach(async () => {
  await service?.stop();
  service = undefined;
  await rm(dir, { recursive: true, force: true });
});

async function start(serialize = createSerialQueue()): Promise<SyncService> {
  const credentials = createFileClientCredentialStore(
    path.join(dir, "paired-clients.json"),
    createTestProtector(),
  );
  await credentials.init();
  pairing = createPairingManager({ credentials });
  const code = pairing.createCode();
  if (!code.ok) {
    throw new Error(code.error.code);
  }
  const redeemed = await pairing.redeem(code.code.value, "Chrome 扩展");
  if (!redeemed.ok) {
    throw new Error(redeemed.error.code);
  }
  token = redeemed.client.token;

  storage = createFileEnvelopeStorage(
    createFileVaultStorage(path.join(dir, "vault.json")),
    path.join(dir, "sync-state.json"),
  );
  migrations = createMigrationManager({
    storage,
    serialize,
    retainVault: (vault) =>
      writeFileAtomic(path.join(dir, "vault.before-migration.json"), JSON.stringify(vault)),
  });

  return startSyncService({
    storage,
    credentials,
    pairing,
    migrations,
    serialize,
    port: 0,
  });
}

function url(pathname: string): string {
  return `http://127.0.0.1:${String(service?.port)}${pathname}`;
}

function submit(body: unknown, authorized = true): Promise<Response> {
  const headers = new Headers({ "content-type": "application/json" });
  headers.set(SYNC_PROTOCOL_VERSION_HEADER, String(SYNC_PROTOCOL_VERSION));
  if (authorized) {
    headers.set("authorization", `Bearer ${token}`);
  }
  return fetch(url(SYNC_SERVICE_PATHS.migration), {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

function status(migrationId: string): Promise<Response> {
  return fetch(url(syncMigrationStatusPath(migrationId)), {
    headers: {
      authorization: `Bearer ${token}`,
      [SYNC_PROTOCOL_VERSION_HEADER]: String(SYNC_PROTOCOL_VERSION),
    },
  });
}

async function stage(): Promise<string> {
  const response = await submit({
    protocolVersion: SYNC_PROTOCOL_VERSION,
    fingerprint: vaultFingerprint(vault),
    vault,
  });
  const body = await response.text();
  expect(response.status, body).toBe(202);
  const parsed = JSON.parse(body) as { migrationId: string; status: string };
  expect(parsed.status).toBe("pending");
  return parsed.migrationId;
}

it("stages an authenticated encrypted vault and reports committed only after confirmation", async () => {
  service = await start();
  const migrationId = await stage();

  expect(await (await status(migrationId)).json()).toEqual({
    migrationId,
    status: "pending",
  });

  expect(await migrations.resolve("adopt-extension", () => true)).toMatchObject({
    ok: true,
    status: { status: "committed", source: "extension", syncRevision: 1, authRevision: 1 },
  });

  expect(await (await status(migrationId)).json()).toEqual({
    migrationId,
    status: "committed",
    source: "extension",
    syncRevision: 1,
    authRevision: 1,
  });
  expect(migrations.snapshot()).toBeUndefined();
});

it("does not replay a committed migration result after a whole-vault reset", async () => {
  service = await start();
  const migrationId = await stage();
  await migrations.resolve("adopt-extension", () => true);
  await storage.reset();

  const response = await status(migrationId);
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ code: "migration-not-found" });
});

it("rejects unauthenticated migration requests and unknown migration ids", async () => {
  service = await start();

  const unauthenticated = await submit(
    { protocolVersion: SYNC_PROTOCOL_VERSION, fingerprint: vaultFingerprint(vault), vault },
    false,
  );
  expect(unauthenticated.status).toBe(401);
  expect(await unauthenticated.json()).toEqual({ code: "not-paired" });

  const missing = await fetch(url(syncMigrationStatusPath("missing")), {
    headers: { authorization: "Bearer unknown-token" },
  });
  expect(missing.status).toBe(401);

  const unknown = await status("missing");
  expect(unknown.status).toBe(404);
  expect(await unknown.json()).toEqual({ code: "migration-not-found" });
  expect(migrations.snapshot()).toBeUndefined();
});

it("rejects a migration queued behind revocation without occupying the pending slot", async () => {
  const queue = createSerialQueue();
  let markQueued = () => {};
  function serialize<T>(action: () => Promise<T>): Promise<T> {
    markQueued();
    return queue(action);
  }
  service = await start(serialize);
  const clientId = pairing.snapshot().clients[0]?.clientId;
  if (clientId === undefined) {
    throw new Error("expected a paired client");
  }

  let releaseRevocation = () => {};
  const allowedToRevoke = new Promise<void>((resolve) => {
    releaseRevocation = resolve;
  });
  const revocation = serialize(async () => {
    await allowedToRevoke;
    return pairing.revokeClient(clientId);
  });
  const stagingQueued = new Promise<void>((resolve) => {
    markQueued = resolve;
  });
  const submission = submit({
    protocolVersion: SYNC_PROTOCOL_VERSION,
    fingerprint: vaultFingerprint(vault),
    vault,
  });
  await stagingQueued;
  releaseRevocation();
  await expect(revocation).resolves.toBe(true);
  const response = await submission;
  expect(response.status).toBe(401);
  expect(await response.json()).toEqual({ code: "not-paired" });
  expect(migrations.snapshot()).toBeUndefined();
});

it("cancels an already staged migration when its client is revoked", async () => {
  service = await start();
  const migrationId = await stage();
  const clientId = pairing.snapshot().clients[0]?.clientId;
  if (clientId === undefined) {
    throw new Error("expected a paired client");
  }

  await expect(pairing.revokeClient(clientId)).resolves.toBe(true);

  expect(migrations.snapshot()).toBeUndefined();
  expect(migrations.status(migrationId)).toEqual({ status: "cancelled" });
});

it("rejects corrupted, unknown-field, and incompatible migration payloads without staging", async () => {
  service = await start();

  const corrupted = await submit({
    protocolVersion: SYNC_PROTOCOL_VERSION,
    fingerprint: vaultFingerprint({
      ...vault,
      payload: { ...vault.payload, ciphertext: "not base64!" },
    }),
    vault: { ...vault, payload: { ...vault.payload, ciphertext: "not base64!" } },
  });
  expect(corrupted.status).toBe(400);
  expect(await corrupted.json()).toEqual({
    code: "vault-integrity-invalid",
    issues: [{ path: "payload.ciphertext", kind: "invalid-base64" }],
  });

  const unknownField = await submit({
    protocolVersion: SYNC_PROTOCOL_VERSION,
    fingerprint: vaultFingerprint(vault),
    vault: { ...vault, entries: [{ password: "hunter2" }] },
  });
  expect(unknownField.status).toBe(400);
  const unknownBody = await unknownField.text();
  expect(JSON.parse(unknownBody)).toEqual({
    code: "invalid-envelope",
    issues: [{ path: "vault.entries", kind: "unknown-field" }],
  });
  expect(unknownBody).not.toContain("hunter2");

  const incompatible = await submit({
    protocolVersion: SYNC_PROTOCOL_VERSION + 1,
    fingerprint: vaultFingerprint(vault),
    vault,
  });
  expect(incompatible.status).toBe(426);
  expect(await incompatible.json()).toEqual({
    code: "protocol-incompatible",
    supportedProtocolVersion: 3,
    receivedProtocolVersion: 4,
  });

  expect(migrations.snapshot()).toBeUndefined();
});

it("notifies connected clients when a migration becomes authoritative", async () => {
  service = await start();
  const socket = new WebSocket(
    `ws://127.0.0.1:${String(service.port)}${SYNC_SERVICE_PATHS.events}?token=${encodeURIComponent(token)}&${SYNC_WEBSOCKET_PROTOCOL_VERSION_PARAM}=${String(SYNC_PROTOCOL_VERSION)}`,
  );
  const ready = new Promise<unknown>((resolve) => {
    socket.once("message", (data) => resolve(JSON.parse(data.toString())));
  });
  await once(socket, "open");
  expect(await ready).toEqual({
    protocolVersion: 3,
    type: "ready",
    syncRevision: 0,
    authRevision: 0,
  });

  const updated = new Promise<unknown>((resolve) => {
    socket.once("message", (data) => resolve(JSON.parse(data.toString())));
  });
  await stage();
  await migrations.resolve("adopt-extension", () => true);

  expect(await updated).toEqual({
    protocolVersion: 3,
    type: "envelope-updated",
    syncRevision: 1,
    authRevision: 1,
  });
  socket.close();
});
