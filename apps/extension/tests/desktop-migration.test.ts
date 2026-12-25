import { once } from "node:events";
import { createServer } from "node:http";

import { SYNC_PROTOCOL_VERSION, SYNC_SERVICE_PATHS } from "@stay-key/protocol";
import { afterEach, expect, it, vi } from "vitest";

import { createDesktopMigration } from "../src/shared/sync/desktop-migration";

import type { DesktopCredential } from "../src/shared/sync/desktop-credential";
import type { DesktopMigrationRecord } from "../src/shared/sync/desktop-migration";
import type { PersistedVault } from "@stay-key/core";
import type { SyncEnvelope } from "@stay-key/protocol";
import type { IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

const legacyVault: PersistedVault = {
  version: 1,
  masterSalt: "CkHRjvWwJzPM332ibt6JjQ==",
  recoverySalt: "UdzQoy0CT/F/mPBJb0U54A==",
  recoveryQuestion: "扩展端问题",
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

const desktopVault: PersistedVault = {
  ...legacyVault,
  recoveryQuestion: "桌面端问题",
  masterSalt: "AAAAAAAAAAAAAAAAAAAAAA==",
  recoverySalt: "AAAAAAAAAAAAAAAAAAAAAA==",
};

const credential: DesktopCredential = {
  clientId: "client-1",
  clientName: "Chrome 扩展",
  token: "token-1",
  pairedAt: 1_000,
};

type Reply = { status: number; body?: unknown };

type MigrationService = {
  url: string;
  submissions: unknown[];
  setSubmitReply(reply: () => Reply): void;
  setStatusReply(reply: (migrationId: string) => Reply): void;
  setEnvelope(envelope: SyncEnvelope | undefined): void;
  stop(): Promise<void>;
};

const services: MigrationService[] = [];

async function startMigrationService(): Promise<MigrationService> {
  const submissions: unknown[] = [];
  let submitReply = (): Reply => ({
    status: 202,
    body: { migrationId: "m-1", status: "pending" },
  });
  let statusReply = (migrationId: string): Reply => ({
    status: 200,
    body: { migrationId, status: "pending" },
  });
  let envelope: SyncEnvelope | undefined;

  const server = createServer(async (request, response) => {
    if (request.headers.authorization !== `Bearer ${credential.token}`) {
      reply(response, 401, { code: "not-paired" });
      return;
    }
    if (request.method === "POST" && request.url === SYNC_SERVICE_PATHS.migration) {
      submissions.push(JSON.parse(await readBody(request)));
      send(response, submitReply());
      return;
    }
    if (request.method === "GET" && request.url?.startsWith(`${SYNC_SERVICE_PATHS.migration}/`)) {
      send(response, statusReply(request.url.slice(`${SYNC_SERVICE_PATHS.migration}/`.length)));
      return;
    }
    if (request.method === "GET" && request.url === SYNC_SERVICE_PATHS.envelope) {
      if (envelope === undefined) {
        response.writeHead(204).end();
        return;
      }
      reply(response, 200, envelope);
      return;
    }
    reply(response, 404, { code: "not-found" });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address() as AddressInfo;

  const service: MigrationService = {
    url: `http://127.0.0.1:${String(address.port)}`,
    submissions,
    setSubmitReply(reply) {
      submitReply = reply;
    },
    setStatusReply(reply) {
      statusReply = reply;
    },
    setEnvelope(next) {
      envelope = next;
    },
    async stop() {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      });
    },
  };
  services.push(service);
  return service;
}

afterEach(async () => {
  while (services.length > 0) {
    await services.pop()?.stop();
  }
});

function send(response: import("node:http").ServerResponse, value: Reply): void {
  if (value.body === undefined) {
    response.writeHead(value.status).end();
    return;
  }
  reply(response, value.status, value.body);
}

function reply(response: import("node:http").ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function setup(options: {
  vault?: PersistedVault;
  credential?: DesktopCredential;
  record?: DesktopMigrationRecord;
  serviceUrl: string;
}) {
  let vault = options.vault;
  let backup: PersistedVault | undefined;
  let record = options.record;
  const onVaultReplaced = vi.fn(async () => undefined);
  const clearPendingCounters = vi.fn(async () => undefined);
  const onVaultReset = vi.fn(async () => {
    record = { status: "failed", reason: "declined" };
  });
  const migration = createDesktopMigration({
    readCredential: async () => options.credential,
    readVault: async () => vault,
    replaceVault: async (next, completed) => {
      vault = next;
      record = completed;
    },
    readBackup: async () => backup,
    writeBackup: async (next) => {
      backup = next;
    },
    readRecord: async () => record,
    writeRecord: async (next) => {
      record = next;
    },
    clearPendingCounters,
    onVaultReplaced,
    onVaultReset,
    serviceUrl: options.serviceUrl,
  });
  return {
    migration,
    vault: () => vault,
    setVault: (next: PersistedVault) => {
      vault = next;
    },
    backup: () => backup,
    record: () => record,
    onVaultReplaced,
    clearPendingCounters,
    onVaultReset,
  };
}

it("cleans up the legacy vault when Desktop reset replaces a keep-desktop migration", async () => {
  const service = await startMigrationService();
  const state = setup({
    vault: legacyVault,
    credential,
    record: { status: "pending", migrationId: "m-1", fingerprint: "fingerprint" },
    serviceUrl: service.url,
  });
  service.setStatusReply((migrationId) => ({
    status: 200,
    body: {
      migrationId,
      status: "committed",
      source: "desktop",
      syncRevision: 2,
      authRevision: 2,
    },
  }));
  service.setEnvelope(undefined);

  await state.migration.init();

  expect(state.onVaultReset).toHaveBeenCalledOnce();
  expect(state.record()).toEqual({ status: "failed", reason: "declined" });
});

it("requires pairing for a legacy vault and leaves it untouched", async () => {
  const service = await startMigrationService();
  const state = setup({ vault: legacyVault, serviceUrl: service.url });

  await state.migration.init();

  expect(state.migration.getState()).toEqual({ status: "required" });
  expect(service.submissions).toEqual([]);
  expect(state.vault()).toEqual(legacyVault);
});

it("submits the complete encrypted vault after pairing and only stages it", async () => {
  const service = await startMigrationService();
  const state = setup({ vault: legacyVault, credential, serviceUrl: service.url });

  await state.migration.init();

  expect(service.submissions).toEqual([
    {
      protocolVersion: 3,
      fingerprint: "30d8eb83c2d9550f",
      vault: legacyVault,
    },
  ]);
  expect(JSON.stringify(service.submissions)).not.toContain("password");
  expect(state.migration.getState()).toEqual({ status: "pending", migrationId: "m-1" });
  expect(state.record()).toMatchObject({ status: "pending", migrationId: "m-1" });
  expect(state.vault()).toEqual(legacyVault);
  expect(state.backup()).toBeUndefined();
});

it("switches to the cache only after the desktop confirms the extension source", async () => {
  const service = await startMigrationService();
  const state = setup({ vault: legacyVault, credential, serviceUrl: service.url });
  await state.migration.init();

  service.setStatusReply((migrationId) => ({
    status: 200,
    body: {
      migrationId,
      status: "committed",
      source: "extension",
      syncRevision: 4,
      authRevision: 1,
    },
  }));
  await state.migration.refresh();

  expect(state.migration.getState()).toEqual({ status: "completed", source: "extension" });
  expect(state.vault()).toEqual(legacyVault);
  expect(state.backup()).toBeUndefined();
  expect(state.onVaultReplaced).not.toHaveBeenCalled();
});

it("adopts the desktop vault as a read-only cache and keeps the extension copy as a rollback", async () => {
  const service = await startMigrationService();
  const state = setup({ vault: legacyVault, credential, serviceUrl: service.url });
  await state.migration.init();

  service.setEnvelope({
    protocolVersion: SYNC_PROTOCOL_VERSION,
    syncRevision: 7,
    authRevision: 2,
    vault: desktopVault,
  });
  service.setStatusReply((migrationId) => ({
    status: 200,
    body: {
      migrationId,
      status: "committed",
      source: "desktop",
      syncRevision: 7,
      authRevision: 2,
    },
  }));
  await state.migration.refresh();

  expect(state.record()).toEqual({ status: "completed", source: "desktop" });
  expect(state.vault()).toEqual(desktopVault);
  expect(state.backup()).toEqual(legacyVault);
  expect(state.onVaultReplaced).toHaveBeenCalledTimes(1);
});

it("keeps the original vault when the desktop cancels the migration", async () => {
  const service = await startMigrationService();
  const state = setup({ vault: legacyVault, credential, serviceUrl: service.url });
  await state.migration.init();

  service.setStatusReply((migrationId) => ({
    status: 200,
    body: { migrationId, status: "cancelled" },
  }));
  await state.migration.refresh();

  expect(state.migration.getState()).toEqual({ status: "failed", reason: "cancelled" });
  expect(state.vault()).toEqual(legacyVault);
  expect(state.onVaultReplaced).not.toHaveBeenCalled();
});

it("reports rejected and busy submissions without changing the original vault", async () => {
  for (const [status, expected] of [
    [400, { status: "failed", reason: "invalid" }],
    [409, { status: "failed", reason: "busy" }],
    [426, { status: "failed", reason: "incompatible" }],
  ] as const) {
    const service = await startMigrationService();
    service.setSubmitReply(() => ({ status, body: { code: "migration-unavailable" } }));
    const state = setup({ vault: legacyVault, credential, serviceUrl: service.url });

    await state.migration.init();

    expect(state.migration.getState()).toEqual(expected);
    expect(state.vault()).toEqual(legacyVault);
  }
});

it("retries a failed migration and reports an unreachable desktop without losing data", async () => {
  const service = await startMigrationService();
  service.setSubmitReply(() => ({ status: 503, body: { code: "service-unavailable" } }));
  const state = setup({ vault: legacyVault, credential, serviceUrl: service.url });
  await state.migration.init();

  expect(state.migration.getState()).toEqual({ status: "failed", reason: "unavailable" });
  expect(state.vault()).toEqual(legacyVault);

  service.setSubmitReply(() => ({
    status: 202,
    body: { migrationId: "m-2", status: "pending" },
  }));
  await state.migration.retry();

  expect(state.migration.getState()).toEqual({ status: "pending", migrationId: "m-2" });
  expect(service.submissions).toHaveLength(2);
});

it("asks for a fresh confirmation when the vault changes during migration", async () => {
  const service = await startMigrationService();
  const state = setup({ vault: legacyVault, credential, serviceUrl: service.url });
  await state.migration.init();

  state.setVault({ ...legacyVault, recoveryQuestion: "迁移等待期间的本地修改" });
  service.setSubmitReply(() => ({
    status: 202,
    body: { migrationId: "m-2", status: "pending" },
  }));
  service.setStatusReply((migrationId) => ({
    status: 200,
    body: {
      migrationId,
      status: "committed",
      source: "extension",
      syncRevision: 1,
      authRevision: 1,
    },
  }));
  await state.migration.refresh();

  expect(service.submissions).toHaveLength(2);
  expect(state.migration.getState()).toEqual({ status: "pending", migrationId: "m-2" });
  expect(state.record()).toMatchObject({ status: "pending", migrationId: "m-2" });
});

it("restores a pending migration after the worker restarts and completes it", async () => {
  const service = await startMigrationService();
  const first = setup({ vault: legacyVault, credential, serviceUrl: service.url });
  await first.migration.init();
  const pending = first.record();
  if (pending?.status !== "pending") {
    throw new Error("expected a pending migration record");
  }

  const restarted = setup({
    vault: legacyVault,
    credential,
    record: pending,
    serviceUrl: service.url,
  });
  service.setStatusReply((migrationId) => ({
    status: 200,
    body: {
      migrationId,
      status: "committed",
      source: "extension",
      syncRevision: 1,
      authRevision: 1,
    },
  }));
  await restarted.migration.init();

  expect(restarted.migration.getState()).toEqual({ status: "completed", source: "extension" });
});

it("reports no migration state when the extension has no vault", async () => {
  const service = await startMigrationService();
  const state = setup({ vault: undefined, credential, serviceUrl: service.url });

  await state.migration.init();

  expect(state.migration.getState()).toBeUndefined();
  expect(service.submissions).toEqual([]);
});

it("uses the loopback Desktop service when no URL is supplied", async () => {
  const calls: string[] = [];
  const migration = createDesktopMigration({
    readCredential: async () => credential,
    readVault: async () => legacyVault,
    replaceVault: async () => undefined,
    readBackup: async () => undefined,
    writeBackup: async () => undefined,
    readRecord: async () => undefined,
    writeRecord: async () => undefined,
    clearPendingCounters: async () => undefined,
    async fetch(input) {
      calls.push(String(input));
      return new Response(JSON.stringify({ migrationId: "m-1", status: "pending" }), {
        status: 202,
        headers: { "content-type": "application/json" },
      });
    },
  });

  await migration.init();

  expect(calls).toEqual(["http://127.0.0.1:58321/v1/migration"]);
});
