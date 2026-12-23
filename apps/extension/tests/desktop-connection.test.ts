import { SYNC_RESET_AUTH_REVISION_HEADER, SYNC_RESET_REVISION_HEADER } from "@stay-key/protocol";
import { afterEach, expect, it, vi } from "vitest";

import { createDesktopConnection } from "../src/shared/sync/desktop-connection";
import {
  encryptedEnvelope,
  remoteUpdate,
  startTestService,
  stopTestServices,
} from "./desktop-service-harness";

import type { DesktopSocket } from "../src/shared/sync/desktop-connection";
import type { DesktopCredential } from "../src/shared/sync/desktop-credential";
import type { DesktopSyncCache } from "../src/shared/sync/desktop-sync-cache";
import type { SyncEnvelope } from "@stay-key/protocol";

const grantedCredential: DesktopCredential = {
  clientId: "client-1",
  clientName: "Chrome 扩展",
  token: "token-1",
  pairedAt: 1_000,
};

afterEach(async () => {
  while (connections.length > 0) {
    connections.pop()?.stop();
  }
  await stopTestServices();
});

function memoryCredentialStore(initial?: DesktopCredential) {
  let stored = initial;
  return {
    ports: {
      readCredential: async () => stored,
      writeCredential: async (credential: DesktopCredential) => {
        stored = credential;
      },
      clearRevokedPairing: async () => {
        stored = undefined;
      },
    },
    stored: () => stored,
  };
}

function memoryCacheStore(initial?: DesktopSyncCache) {
  let stored = initial;
  return {
    ports: {
      readCache: async () => stored,
      writeCache: async (cache: DesktopSyncCache) => {
        stored = cache;
      },
      removeCache: async () => {
        stored = undefined;
      },
    },
    stored: () => stored,
  };
}

const connections: Array<{ stop(): void }> = [];

function connect(serviceUrl: string, credentials: ReturnType<typeof memoryCredentialStore>) {
  const connection = createDesktopConnection({ ...credentials.ports, serviceUrl });
  connections.push(connection);
  return connection;
}

it("pairs with a Desktop code, stores the client credential, and opens the event stream", async () => {
  const service = await startTestService();
  const credentials = memoryCredentialStore();
  const connection = connect(service.url, credentials);

  await connection.init();
  expect(connection.getState().status).toBe("unpaired");

  await expect(connection.pair(" abcd-2345 ")).resolves.toEqual({ ok: true });
  expect(service.pairings).toEqual(["ABCD2345"]);
  expect(credentials.stored()).toEqual(grantedCredential);

  await vi.waitFor(() => expect(connection.getState().status).toBe("connected"));
  await vi.waitFor(() => expect(service.tokens).toEqual(["token-1"]));
  await vi.waitFor(() =>
    expect(connection.getState()).toMatchObject({ syncRevision: 0, authRevision: 0 }),
  );
});

it("reports an explicit pairing error and keeps no credential", async () => {
  const service = await startTestService(() => ({
    status: 401,
    body: { code: "pairing-code-expired" },
  }));
  const credentials = memoryCredentialStore();
  const connection = connect(service.url, credentials);

  await connection.init();
  await expect(connection.pair("ABCD2345")).resolves.toEqual({
    ok: false,
    error: "expired-code",
  });
  expect(credentials.stored()).toBeUndefined();
  expect(connection.getState().status).toBe("unpaired");
});

it("reports an unreachable Desktop without pairing this client", async () => {
  const credentials = memoryCredentialStore();
  const connection = connect("http://127.0.0.1:1", credentials);

  await connection.init();
  await expect(connection.pair("ABCD2345")).resolves.toEqual({
    ok: false,
    error: "service-unavailable",
  });
  expect(credentials.stored()).toBeUndefined();
  expect(connection.getState().status).toBe("unpaired");
});

it("uses the default loopback Desktop URL when no service URL is supplied", async () => {
  const credentials = memoryCredentialStore();
  const request = vi.fn(
    async () =>
      new Response(JSON.stringify({ code: "pairing-code-invalid" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      }),
  );
  const connection = createDesktopConnection({ ...credentials.ports, fetch: request });
  connections.push(connection);

  await connection.init();
  await expect(connection.pair("ABCD2345")).resolves.toEqual({
    ok: false,
    error: "invalid-code",
  });
  expect(request).toHaveBeenCalledWith(
    "http://127.0.0.1:58321/v1/pairing",
    expect.objectContaining({ method: "POST" }),
  );
});

it("clears pending local reconciliation state after pairing", async () => {
  const service = await startTestService();
  const credentials = memoryCredentialStore();
  const onLocalSubmit = vi.fn(async () => undefined);
  const onPair = vi.fn(async () => undefined);
  const connection = createDesktopConnection({
    ...credentials.ports,
    serviceUrl: service.url,
    onLocalSubmit,
    onPair,
  });
  connections.push(connection);

  await connection.init();
  await expect(connection.pair("ABCD2345")).resolves.toEqual({ ok: true });
  expect(onLocalSubmit).not.toHaveBeenCalled();
  expect(onPair).toHaveBeenCalledTimes(1);
});

it("reconnects the event stream after Desktop drops the connection", async () => {
  const service = await startTestService();
  const credentials = memoryCredentialStore();
  const connection = connect(service.url, credentials);

  await connection.init();
  await connection.pair("ABCD2345");
  await vi.waitFor(() => expect(connection.getState().status).toBe("connected"));
  await vi.waitFor(() => expect(service.tokens).toHaveLength(1));

  service.dropConnections();
  await vi.waitFor(() => expect(connection.getState().status).toBe("disconnected"));

  await connection.ensureConnected();
  await vi.waitFor(() => expect(connection.getState().status).toBe("connected"));
  await vi.waitFor(() => expect(service.tokens).toHaveLength(2));
});

it("restores an authorized connection from storage after the worker restarts", async () => {
  const service = await startTestService();
  const credentials = memoryCredentialStore();
  const first = connect(service.url, credentials);

  await first.init();
  await first.pair("ABCD2345");
  await vi.waitFor(() => expect(first.getState().status).toBe("connected"));
  first.stop();

  const restarted = connect(service.url, credentials);
  await restarted.init();

  await vi.waitFor(() => expect(restarted.getState().status).toBe("connected"));
  expect(service.pairings).toHaveLength(1);
  expect(service.tokens).toEqual(["token-1", "token-1"]);
});

it("saves the encrypted envelope cache after pairing", async () => {
  const envelope = await encryptedEnvelope("123456");
  const service = await startTestService(undefined, envelope);
  const credentials = memoryCredentialStore();
  const cache = memoryCacheStore();
  const connection = createDesktopConnection({
    ...credentials.ports,
    ...cache.ports,
    serviceUrl: service.url,
    now: () => 1_700_000_000_000,
  });
  connections.push(connection);

  await connection.init();
  await expect(connection.pair("ABCD2345")).resolves.toEqual({ ok: true });

  await vi.waitFor(() => expect(cache.stored()).toEqual({ envelope, cachedAt: 1_700_000_000_000 }));
  expect(connection.getState()).toMatchObject({
    status: "connected",
    syncRevision: 1,
    authRevision: 1,
    cachedAt: 1_700_000_000_000,
  });
  const serialized = JSON.stringify(cache.stored());
  expect(serialized).not.toContain("123456");
  expect(serialized).not.toContain("Mochi the cat");
  expect(serialized).not.toContain("dekRaw");
});

it("clears the previous Desktop's persisted cache when re-pairing", async () => {
  const stale = await encryptedEnvelope("123456", [], 99);
  const service = await startTestService();
  const credentials = memoryCredentialStore(grantedCredential);
  const cache = memoryCacheStore({ envelope: stale, cachedAt: 1_700_000_000_000 });
  const connection = createDesktopConnection({
    ...credentials.ports,
    ...cache.ports,
    serviceUrl: service.url,
  });
  connections.push(connection);

  await connection.init();
  expect(cache.stored()?.envelope.syncRevision).toBe(99);

  await expect(connection.pair("ABCD2345")).resolves.toEqual({ ok: true });
  await vi.waitFor(() => expect(connection.getState().status).toBe("connected"));
  expect(cache.stored()).toBeUndefined();
  expect(connection.getState().cachedAt).toBeUndefined();
});

it("does not persist a new credential when previous cache cleanup fails", async () => {
  const service = await startTestService();
  const credentials = memoryCredentialStore(grantedCredential);
  const writeCredential = vi.fn(async () => undefined);
  const connection = createDesktopConnection({
    ...credentials.ports,
    writeCredential,
    serviceUrl: service.url,
    removeCache: async () => {
      throw new Error("cache cleanup failed");
    },
  });
  connections.push(connection);

  await connection.init();
  await expect(connection.pair("ABCD2345")).resolves.toEqual({
    ok: false,
    error: "service-unavailable",
  });
  expect(writeCredential).not.toHaveBeenCalled();
});

it("refreshes the cache and reports the envelope when Desktop publishes an update", async () => {
  const first = await encryptedEnvelope("123456", [], 1);
  const service = await startTestService(undefined, first);
  const credentials = memoryCredentialStore();
  const cache = memoryCacheStore();
  const reported: SyncEnvelope[] = [];
  const connection = createDesktopConnection({
    ...credentials.ports,
    ...cache.ports,
    serviceUrl: service.url,
    onEnvelope: async (envelope) => {
      reported.push(envelope);
    },
  });
  connections.push(connection);

  await connection.init();
  await connection.pair("ABCD2345");
  await vi.waitFor(() => expect(cache.stored()?.envelope).toEqual(first));

  const second = await encryptedEnvelope("654321", [], 2);
  service.setEnvelope(second);

  await vi.waitFor(() => expect(cache.stored()?.envelope).toEqual(second));
  expect(reported).toEqual([first, second]);
  expect(connection.getState()).toMatchObject({ syncRevision: 2, authRevision: 1 });
});

it("retries a snapshot deferred during migration even if Desktop has no newer revision", async () => {
  const envelope = await encryptedEnvelope("123456");
  const service = await startTestService(undefined, envelope);
  const credentials = memoryCredentialStore(grantedCredential);
  const cache = memoryCacheStore();
  const pending = createDesktopConnection({
    ...credentials.ports,
    ...cache.ports,
    serviceUrl: service.url,
    onEnvelope: async () => false,
  });
  connections.push(pending);
  await pending.init();
  await vi.waitFor(() => expect(cache.stored()?.envelope).toEqual(envelope));
  pending.stop();

  const apply = vi.fn(async () => true);
  const restarted = createDesktopConnection({
    ...credentials.ports,
    ...cache.ports,
    serviceUrl: service.url,
    onEnvelope: apply,
  });
  connections.push(restarted);
  await restarted.init();

  await vi.waitFor(() => expect(apply).toHaveBeenCalledWith(envelope, { authChanged: true }));
  await vi.waitFor(() => expect(restarted.hasPendingAuthChange()).toBe(false));
});

it("restores the cached envelope timestamp after a worker restart while Desktop is offline", async () => {
  const envelope = await encryptedEnvelope("123456", [], 7);
  const credentials = memoryCredentialStore(grantedCredential);
  const cache = memoryCacheStore({ envelope, cachedAt: 1_700_000_000_000 });
  const connection = createDesktopConnection({
    ...credentials.ports,
    ...cache.ports,
    serviceUrl: "http://127.0.0.1:1",
    reconnectDelayMs: () => 60_000,
  });
  connections.push(connection);

  await connection.init();

  await vi.waitFor(() => expect(connection.getState().status).toBe("disconnected"));
  expect(connection.getState()).toMatchObject({
    syncRevision: 7,
    authRevision: 1,
    cachedAt: 1_700_000_000_000,
  });
  expect(cache.stored()?.envelope).toEqual(envelope);
});

it("fails initialization when cache cleanup fails", async () => {
  const credentials = memoryCredentialStore(grantedCredential);
  const connection = createDesktopConnection({
    ...credentials.ports,
    serviceUrl: "http://127.0.0.1:1",
    readCache: async () => {
      throw new Error("cache cleanup failed");
    },
  });
  connections.push(connection);

  await expect(connection.init()).rejects.toThrow("cache cleanup failed");
  expect(connection.getState().status).toBe("unpaired");
});

it("refreshes the cache from Desktop after the service recovers", async () => {
  const first = await encryptedEnvelope("123456", [], 1);
  const service = await startTestService(undefined, first);
  const credentials = memoryCredentialStore();
  const cache = memoryCacheStore();
  const connection = createDesktopConnection({
    ...credentials.ports,
    ...cache.ports,
    serviceUrl: service.url,
    reconnectDelayMs: () => 60_000,
  });
  connections.push(connection);

  await connection.init();
  await connection.pair("ABCD2345");
  await vi.waitFor(() => expect(cache.stored()?.envelope).toEqual(first));

  service.dropConnections();
  await vi.waitFor(() => expect(connection.getState().status).toBe("disconnected"));

  const second = await encryptedEnvelope("123456", [], 2);
  service.setEnvelope(second);

  await connection.ensureConnected();
  await vi.waitFor(() => expect(connection.getState().status).toBe("connected"));
  await vi.waitFor(() => expect(cache.stored()?.envelope).toEqual(second));
});

it("refreshes the cache on demand while already connected", async () => {
  const first = await encryptedEnvelope("123456", [], 1);
  const service = await startTestService(undefined, first);
  const credentials = memoryCredentialStore();
  const cache = memoryCacheStore();
  const connection = createDesktopConnection({
    ...credentials.ports,
    ...cache.ports,
    serviceUrl: service.url,
  });
  connections.push(connection);

  await connection.init();
  await connection.pair("ABCD2345");
  await vi.waitFor(() => expect(cache.stored()?.envelope).toEqual(first));

  const second = await encryptedEnvelope("123456", [], 2);
  service.setEnvelope(second, { broadcast: false });

  await connection.ensureConnected();
  await vi.waitFor(() => expect(cache.stored()?.envelope).toEqual(second));
  expect(connection.getState().status).toBe("connected");
});

it("submits a vault and advances the cached revision on success", async () => {
  const first = await encryptedEnvelope("123456", [], 1);
  const service = await startTestService(undefined, first);
  const credentials = memoryCredentialStore();
  const cache = memoryCacheStore();
  const connection = createDesktopConnection({
    ...credentials.ports,
    ...cache.ports,
    serviceUrl: service.url,
  });
  connections.push(connection);

  await connection.init();
  await connection.pair("ABCD2345");
  await vi.waitFor(() => expect(cache.stored()?.envelope).toEqual(first));

  const result = await connection.submit(first.vault);
  expect(result.ok).toBe(true);
  if (result.ok) {
    expect(result.envelope.syncRevision).toBe(2);
  }
  expect(service.submissions[0]?.syncRevision).toBe(1);
  expect(cache.stored()?.envelope.syncRevision).toBe(2);
  expect(connection.getState().syncRevision).toBe(2);
});

it("applies an idempotent counter response when reconciliation already advanced applied", async () => {
  const first = await encryptedEnvelope("123456", [], 1);
  const second = { ...first, syncRevision: 2 };
  const service = await startTestService(undefined, first);
  const credentials = memoryCredentialStore(grantedCredential);
  const cache = memoryCacheStore({ envelope: first, cachedAt: 1_700_000_000_000 });
  let pending = true;
  const clear = vi.fn(async () => undefined);
  const onCounterOperationAck = vi.fn(async () => {
    pending = false;
  });
  const connection = createDesktopConnection({
    ...credentials.ports,
    ...cache.ports,
    serviceUrl: service.url,
    fetch: async (input, init) => {
      if (init?.method === "PUT") {
        return new Response(JSON.stringify(second), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (init?.method === undefined) {
        return new Response(JSON.stringify(second), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return fetch(input, init);
    },
    reconcileEnvelope: async (envelope) => ({
      envelope: { ...envelope, vault: { ...envelope.vault, masterFailCount: 1 } },
      operationId: "operation-1",
      clear,
    }),
    hasPendingReconciliation: async () => pending,
    onCounterOperationAck,
  });
  connections.push(connection);

  await connection.init();

  await vi.waitFor(() => expect(onCounterOperationAck).toHaveBeenCalledWith("operation-1", second));
  expect(clear).toHaveBeenCalledTimes(1);
  expect(cache.stored()?.envelope).toEqual(second);
  expect(connection.getState().syncRevision).toBe(2);
});

it("does not roll back a newer envelope when a counter response arrives late", async () => {
  const first = await encryptedEnvelope("123456", [], 1);
  const counterResponse = {
    ...first,
    syncRevision: 2,
    vault: { ...first.vault, masterFailCount: 1 },
  };
  const service = await startTestService(undefined, first);
  const credentials = memoryCredentialStore(grantedCredential);
  const cache = memoryCacheStore({ envelope: first, cachedAt: 1_700_000_000_000 });
  let releasePut = () => {};
  let markPutStarted = () => {};
  const putStarted = new Promise<void>((resolve) => {
    markPutStarted = resolve;
  });
  const putBlocked = new Promise<void>((resolve) => {
    releasePut = resolve;
  });
  const onCounterOperationAck = vi.fn(async () => undefined);
  const connection = createDesktopConnection({
    ...credentials.ports,
    ...cache.ports,
    serviceUrl: service.url,
    fetch: async (input, init) => {
      if (init?.method === "PUT") {
        markPutStarted();
        await putBlocked;
        return new Response(JSON.stringify(counterResponse), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return fetch(input, init);
    },
    onCounterOperationAck,
  });
  connections.push(connection);

  await connection.init();
  await vi.waitFor(() => expect(cache.stored()?.envelope).toEqual(first));

  const submitting = connection.submit(
    { ...first.vault, masterFailCount: 1 },
    { baseSyncRevision: 1, operationId: "operation-1" },
  );
  await putStarted;

  const latest = await remoteUpdate(first, "123456", [], 3);
  service.setEnvelope(latest);
  await vi.waitFor(() => expect(cache.stored()?.envelope).toEqual(latest));

  releasePut();
  await expect(submitting).resolves.toMatchObject({ ok: true });
  await vi.waitFor(() => expect(onCounterOperationAck).toHaveBeenCalledWith("operation-1", latest));
  expect(cache.stored()?.envelope).toEqual(latest);
  expect(connection.getState().syncRevision).toBe(3);
});

it("applies the original remote snapshot when counter reconciliation submission fails", async () => {
  const first = await encryptedEnvelope("123456", [], 1);
  const second = { ...first, syncRevision: 2 };
  const service = await startTestService(undefined, first);
  const credentials = memoryCredentialStore(grantedCredential);
  const cache = memoryCacheStore({ envelope: first, cachedAt: 1_700_000_000_000 });
  const onEnvelope = vi.fn(async () => true);
  const clear = vi.fn(async () => undefined);
  const onCounterOperationAck = vi.fn(async () => undefined);
  const connection = createDesktopConnection({
    ...credentials.ports,
    ...cache.ports,
    serviceUrl: service.url,
    fetch: async (_input, init) => {
      if (init?.method === "PUT") {
        return new Response(
          JSON.stringify({
            code: "sync-conflict",
            expectedSyncRevision: 2,
            currentSyncRevision: 2,
          }),
          { status: 409, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify(second), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
    reconcileEnvelope: async (envelope) => ({
      envelope: { ...envelope, vault: { ...envelope.vault, masterFailCount: 1 } },
      operationId: "operation-1",
      clear,
    }),
    hasPendingReconciliation: async () => true,
    onEnvelope,
    onCounterOperationAck,
  });
  connections.push(connection);

  await connection.init();

  await vi.waitFor(() => expect(onEnvelope).toHaveBeenCalledWith(second, { authChanged: false }));
  expect(cache.stored()?.envelope).toEqual(second);
  expect(clear).not.toHaveBeenCalled();
  expect(onCounterOperationAck).not.toHaveBeenCalled();
});

it("locks when an idempotent counter response contains a newer auth revision", async () => {
  const first = await encryptedEnvelope("123456", [], 1);
  const fetched = { ...first, syncRevision: 2, authRevision: 2 };
  const raced = fetched;
  const service = await startTestService(undefined, first);
  const credentials = memoryCredentialStore(grantedCredential);
  const cacheStore = memoryCacheStore({ envelope: first, cachedAt: 1_700_000_000_000 });
  const writes: DesktopSyncCache[] = [];
  const onEnvelope = vi.fn(async () => true);
  const onRemoteAuthChange = vi.fn(async () => undefined);
  let pending = true;
  const connection = createDesktopConnection({
    ...credentials.ports,
    ...cacheStore.ports,
    async writeCache(next) {
      writes.push(next);
      await cacheStore.ports.writeCache(next);
    },
    serviceUrl: service.url,
    fetch: async (_input, init) => {
      if (init?.method === "PUT") {
        expect(writes.some((entry) => entry.requiredAuthRevision === 2)).toBe(true);
        return new Response(JSON.stringify(raced), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify(fetched), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
    reconcileEnvelope: async (envelope) => ({
      envelope: { ...envelope, vault: { ...envelope.vault, masterFailCount: 1 } },
      operationId: "operation-1",
      clear: async () => undefined,
    }),
    hasPendingReconciliation: async () => pending,
    onEnvelope,
    onRemoteAuthChange,
    async onCounterOperationAck() {
      pending = false;
    },
  });
  connections.push(connection);

  await connection.init();

  await vi.waitFor(() => expect(onRemoteAuthChange).toHaveBeenCalledOnce());
  expect(onEnvelope).toHaveBeenCalledWith(raced, { authChanged: false });
});

it("clears a revoked pairing when counter reconciliation receives a 401", async () => {
  const first = await encryptedEnvelope("123456", [], 1);
  const second = { ...first, syncRevision: 2 };
  const service = await startTestService(undefined, first);
  const credentials = memoryCredentialStore(grantedCredential);
  const cache = memoryCacheStore({ envelope: first, cachedAt: 1_700_000_000_000 });
  const clearRevokedPairing = vi.fn(async () => undefined);
  const connection = createDesktopConnection({
    ...credentials.ports,
    ...cache.ports,
    clearRevokedPairing,
    serviceUrl: service.url,
    fetch: async (_input, init) => {
      if (init?.method === "PUT") {
        return new Response(JSON.stringify({ code: "credential-revoked" }), {
          status: 401,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify(second), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
    reconcileEnvelope: async (envelope) => ({
      envelope: { ...envelope, vault: { ...envelope.vault, masterFailCount: 1 } },
      operationId: "operation-1",
      clear: async () => undefined,
    }),
    hasPendingReconciliation: async () => true,
  });
  connections.push(connection);

  await connection.init();

  await vi.waitFor(() => expect(clearRevokedPairing).toHaveBeenCalledOnce());
});

it("persists a required auth revision without a cache and restores the gate", async () => {
  const first = await encryptedEnvelope("123456", [], 1);
  const newer = { ...first, syncRevision: 2, authRevision: 2 };
  const service = await startTestService(undefined, first);
  const credentials = memoryCredentialStore(grantedCredential);
  const writeRequiredAuthRevision = vi.fn(async () => undefined);
  const connection = createDesktopConnection({
    ...credentials.ports,
    serviceUrl: service.url,
    fetch: async () =>
      new Response(JSON.stringify(newer), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    writeRequiredAuthRevision,
    onEnvelope: async () => false,
  });
  connections.push(connection);

  await connection.init();
  await vi.waitFor(() => expect(writeRequiredAuthRevision).toHaveBeenCalledWith(2));
  expect(connection.hasPendingAuthChange()).toBe(true);
  connection.stop();

  const restarted = createDesktopConnection({
    ...credentials.ports,
    serviceUrl: "http://127.0.0.1:1",
    readRequiredAuthRevision: async () => 2,
  });
  connections.push(restarted);
  await restarted.init();
  expect(restarted.hasPendingAuthChange()).toBe(true);
});

it("cleans up a missed reset from HTTP headers before applying a replacement vault", async () => {
  const first = await encryptedEnvelope("123456", [], 1);
  const replacement = { ...first, syncRevision: 3 };
  const service = await startTestService(undefined, first);
  const credentials = memoryCredentialStore(grantedCredential);
  const cache = memoryCacheStore({ envelope: first, cachedAt: 1_700_000_000_000 });
  const onVaultReset = vi.fn(async () => undefined);
  const onEnvelope = vi.fn(async () => true);
  let firstGet = true;
  const connection = createDesktopConnection({
    ...credentials.ports,
    ...cache.ports,
    serviceUrl: service.url,
    fetch: async () => {
      const headers = new Headers({ "content-type": "application/json" });
      if (firstGet) {
        firstGet = false;
        headers.set(SYNC_RESET_REVISION_HEADER, "2");
        headers.set(SYNC_RESET_AUTH_REVISION_HEADER, "1");
      }
      return new Response(JSON.stringify(replacement), { status: 200, headers });
    },
    onVaultReset,
    onEnvelope,
  });
  connections.push(connection);

  await connection.init();

  await vi.waitFor(() =>
    expect(onVaultReset).toHaveBeenCalledWith({ syncRevision: 2, authRevision: 1 }),
  );
  await vi.waitFor(() =>
    expect(onEnvelope).toHaveBeenCalledWith(replacement, { authChanged: false }),
  );
});

it("cleans up a missed reset from counter PUT response headers", async () => {
  const first = await encryptedEnvelope("123456", [], 1);
  const replacement = { ...first, syncRevision: 3 };
  const service = await startTestService(undefined, first);
  const credentials = memoryCredentialStore(grantedCredential);
  const cache = memoryCacheStore({ envelope: first, cachedAt: 1_700_000_000_000 });
  const onVaultReset = vi.fn(async () => undefined);
  const onEnvelope = vi.fn(async () => true);
  const connection = createDesktopConnection({
    ...credentials.ports,
    ...cache.ports,
    serviceUrl: service.url,
    fetch: async (_input, init) => {
      const headers = new Headers({ "content-type": "application/json" });
      if (init?.method === "PUT") {
        headers.set(SYNC_RESET_REVISION_HEADER, "2");
        headers.set(SYNC_RESET_AUTH_REVISION_HEADER, "1");
        return new Response(JSON.stringify(replacement), { status: 200, headers });
      }
      return new Response(JSON.stringify(first), { status: 200, headers });
    },
    onVaultReset,
    onEnvelope,
  });
  connections.push(connection);

  await connection.init();
  await vi.waitFor(() => expect(cache.stored()?.envelope).toEqual(first));
  await expect(
    connection.submit(replacement.vault, { operationId: "operation-1" }),
  ).resolves.toMatchObject({ ok: true });

  expect(onVaultReset).toHaveBeenCalledWith({ syncRevision: 2, authRevision: 1 });
  expect(onEnvelope).toHaveBeenCalledWith(replacement, { authChanged: false });
});

it("reports a conflict with both revisions and has refreshed the cache before returning", async () => {
  const first = await encryptedEnvelope("123456", [], 1);
  const service = await startTestService(undefined, first);
  const credentials = memoryCredentialStore();
  const cache = memoryCacheStore();
  const connection = createDesktopConnection({
    ...credentials.ports,
    ...cache.ports,
    serviceUrl: service.url,
  });
  connections.push(connection);

  await connection.init();
  await connection.pair("ABCD2345");
  await vi.waitFor(() => expect(cache.stored()?.envelope).toEqual(first));

  service.setEnvelope({ ...first, syncRevision: 2 }, { broadcast: false });
  await expect(connection.submit(first.vault)).resolves.toEqual({
    ok: false,
    reason: "conflict",
  });
  expect(connection.getState().conflict).toEqual({
    expectedSyncRevision: 1,
    currentSyncRevision: 2,
  });
  expect(cache.stored()?.envelope.syncRevision).toBe(2);
  expect(connection.getState().syncRevision).toBe(2);
});

it("rejects a 409 whose body is not a sync conflict instead of guessing revisions", async () => {
  const first = await encryptedEnvelope("123456", [], 1);
  const service = await startTestService(undefined, first);
  const credentials = memoryCredentialStore();
  const connection = createDesktopConnection({
    ...credentials.ports,
    serviceUrl: service.url,
    fetch: async (input, init) => {
      const response = await fetch(input, init);
      return init?.method === "PUT" && response.status === 409
        ? new Response("not an envelope error", { status: 409 })
        : response;
    },
  });
  connections.push(connection);

  await connection.init();
  await connection.pair("ABCD2345");
  await vi.waitFor(() => expect(connection.getState().status).toBe("connected"));

  service.setEnvelope({ ...first, syncRevision: 2 }, { broadcast: false });
  await expect(connection.submit(first.vault)).resolves.toEqual({
    ok: false,
    reason: "unavailable",
  });
  expect(connection.getState().conflict).toBeUndefined();
});

it("clears a reset vault over HTTP even when no sync cache was persisted", async () => {
  const service = await startTestService(undefined, await encryptedEnvelope("123456", [], 1));
  service.resetVault();
  const credentials = memoryCredentialStore(grantedCredential);
  const reset = vi.fn(async () => undefined);
  const connection = createDesktopConnection({
    ...credentials.ports,
    serviceUrl: service.url,
    reconnectDelayMs: () => 60_000,
    onVaultReset: reset,
    createSocket: () => {
      const socket: DesktopSocket = {
        close() {},
        onopen: null,
        onmessage: null,
        onclose: null,
        onerror: null,
      };
      queueMicrotask(() => {
        socket.onopen?.(new Event("open"));
        socket.onclose?.(new Event("close") as CloseEvent);
      });
      return socket;
    },
  });
  connections.push(connection);

  await connection.init();

  await vi.waitFor(() => expect(reset).toHaveBeenCalled());
  expect(connection.getState().status).toBe("disconnected");
});

it("does not install a conflict body that arrives after a vault reset", async () => {
  const first = await encryptedEnvelope("123456", [], 1);
  const service = await startTestService(undefined, first);
  const credentials = memoryCredentialStore();
  const cache = memoryCacheStore();
  let releaseBody = () => {};
  const blockedBody = new Promise<void>((resolve) => {
    releaseBody = resolve;
  });
  let bodyRead = () => {};
  const reading = new Promise<void>((resolve) => {
    bodyRead = resolve;
  });
  const reset = vi.fn(async () => undefined);
  const connection = createDesktopConnection({
    ...credentials.ports,
    ...cache.ports,
    serviceUrl: service.url,
    onVaultReset: reset,
    fetch: async (input, init) => {
      const response = await fetch(input, init);
      if (init?.method === "PUT" && response.status === 409) {
        const body = await response.text();
        const delayed = new Response(body, { status: 409, headers: response.headers });
        delayed.json = async () => {
          bodyRead();
          await blockedBody;
          return JSON.parse(body);
        };
        return delayed;
      }
      return response;
    },
  });
  connections.push(connection);

  await connection.init();
  await connection.pair("ABCD2345");
  await vi.waitFor(() => expect(cache.stored()?.envelope).toEqual(first));
  service.setEnvelope({ ...first, syncRevision: 2 }, { broadcast: false });

  const submitting = connection.submit(first.vault);
  await reading;
  service.resetVault();
  await vi.waitFor(() => expect(reset).toHaveBeenCalled());
  releaseBody();

  await expect(submitting).resolves.toEqual({ ok: false, reason: "unavailable" });
  expect(connection.getState().conflict).toBeUndefined();
});

it("ignores a delayed protocol error from the previous pairing", async () => {
  const service = await startTestService();
  const credentials = memoryCredentialStore();
  let releaseResponse = () => {};
  const blockedResponse = new Promise<void>((resolve) => {
    releaseResponse = resolve;
  });
  let responseReady = () => {};
  const waiting = new Promise<void>((resolve) => {
    responseReady = resolve;
  });
  let delayProtocolError = false;
  const connection = createDesktopConnection({
    ...credentials.ports,
    serviceUrl: service.url,
    fetch: async (input, init) => {
      if (delayProtocolError && init?.method === undefined) {
        delayProtocolError = false;
        const response = new Response(null, { status: 426 });
        responseReady();
        await blockedResponse;
        return response;
      }
      return fetch(input, init);
    },
  });
  connections.push(connection);

  await connection.init();
  await connection.pair("ABCD2345");
  await vi.waitFor(() => expect(connection.getState().status).toBe("connected"));

  delayProtocolError = true;
  const refreshing = connection.ensureConnected();
  await waiting;
  await expect(connection.pair("ABCD2345")).resolves.toEqual({ ok: true });
  releaseResponse();
  await refreshing;

  expect(connection.getState().incompatible).toBeUndefined();
  await vi.waitFor(() => expect(connection.getState().status).toBe("connected"));
});

it("clears a stale conflict when re-pairing to another Desktop", async () => {
  const first = await encryptedEnvelope("123456", [], 1);
  const service = await startTestService(undefined, first);
  const credentials = memoryCredentialStore();
  const connection = createDesktopConnection({
    ...credentials.ports,
    serviceUrl: service.url,
  });
  connections.push(connection);

  await connection.init();
  await connection.pair("ABCD2345");
  await vi.waitFor(() => expect(connection.getState().status).toBe("connected"));

  service.setEnvelope({ ...first, syncRevision: 2 }, { broadcast: false });
  await connection.submit(first.vault);
  expect(connection.getState().conflict).toBeDefined();

  await expect(connection.pair("ABCD2345")).resolves.toEqual({ ok: true });
  expect(connection.getState().conflict).toBeUndefined();
});

it("keeps the conflict visible until a submit succeeds", async () => {
  const first = await encryptedEnvelope("123456", [], 1);
  const service = await startTestService(undefined, first);
  const credentials = memoryCredentialStore();
  const cache = memoryCacheStore();
  const connection = createDesktopConnection({
    ...credentials.ports,
    ...cache.ports,
    serviceUrl: service.url,
  });
  connections.push(connection);

  await connection.init();
  await connection.pair("ABCD2345");
  await vi.waitFor(() => expect(cache.stored()?.envelope).toEqual(first));

  service.setEnvelope({ ...first, syncRevision: 2 }, { broadcast: false });
  await connection.submit(first.vault);
  expect(connection.getState().conflict).toEqual({
    expectedSyncRevision: 1,
    currentSyncRevision: 2,
  });

  const latest = service.currentEnvelope();
  if (latest === undefined) {
    throw new Error("expected the service to hold an envelope");
  }
  await expect(connection.submit(latest.vault)).resolves.toMatchObject({ ok: true });
  expect(connection.getState().conflict).toBeUndefined();
});

it("clears the conflict after an explicit refresh reaches the current revision", async () => {
  const first = await encryptedEnvelope("123456", [], 1);
  const service = await startTestService(undefined, first);
  const credentials = memoryCredentialStore();
  const cache = memoryCacheStore();
  const connection = createDesktopConnection({
    ...credentials.ports,
    ...cache.ports,
    serviceUrl: service.url,
  });
  connections.push(connection);

  await connection.init();
  await connection.pair("ABCD2345");
  await vi.waitFor(() => expect(cache.stored()?.envelope).toEqual(first));

  service.setEnvelope({ ...first, syncRevision: 2 }, { broadcast: false });
  await connection.submit(first.vault);
  expect(connection.getState().conflict).toBeDefined();

  await connection.ensureConnected();
  expect(connection.getState().conflict).toBeUndefined();
  expect(connection.getState().syncRevision).toBe(2);
});

it("reports authChanged to the envelope consumer when the authentication revision rises", async () => {
  const first = await encryptedEnvelope("123456", [], 1);
  const service = await startTestService(undefined, first);
  const credentials = memoryCredentialStore();
  const cache = memoryCacheStore();
  const reported: Array<{ syncRevision: number; authChanged: boolean }> = [];
  const connection = createDesktopConnection({
    ...credentials.ports,
    ...cache.ports,
    serviceUrl: service.url,
    onEnvelope: async (envelope, info) => {
      reported.push({ syncRevision: envelope.syncRevision, authChanged: info.authChanged });
    },
  });
  connections.push(connection);

  await connection.init();
  await connection.pair("ABCD2345");
  await vi.waitFor(() => expect(reported).toHaveLength(1));
  expect(reported[0]).toEqual({ syncRevision: 1, authChanged: false });

  service.setEnvelope({ ...first, syncRevision: 2, authRevision: 2 });
  await vi.waitFor(() => expect(reported).toHaveLength(2));
  expect(reported[1]).toEqual({ syncRevision: 2, authChanged: true });
});

it("does not treat the echo of its own auth-bumping submit as a remote credential change", async () => {
  const first = await encryptedEnvelope("123456", [], 1);
  const service = await startTestService(undefined, first);
  const credentials = memoryCredentialStore(grantedCredential);
  const cache = memoryCacheStore({ envelope: first, cachedAt: 1_700_000_000_000 });
  const reported: Array<{ syncRevision: number; authChanged: boolean }> = [];
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let gatePut = false;
  const connection = createDesktopConnection({
    ...credentials.ports,
    ...cache.ports,
    serviceUrl: service.url,
    fetch: async (input, init) => {
      const shouldGate = gatePut && init?.method === "PUT";
      if (shouldGate) {
        gatePut = false;
      }
      const response = await fetch(input, init);
      if (shouldGate) {
        await gate;
      }
      return response;
    },
    onEnvelope: async (envelope, info) => {
      reported.push({ syncRevision: envelope.syncRevision, authChanged: info.authChanged });
    },
  });
  connections.push(connection);

  await connection.init();
  await vi.waitFor(() => expect(connection.getState().status).toBe("connected"));

  gatePut = true;
  const submitting = connection.submit(first.vault, { authChanged: true });
  await vi.waitFor(() => expect(gatePut).toBe(false));
  expect(reported).toHaveLength(0);

  release();
  await expect(submitting).resolves.toMatchObject({ ok: true });
  await connection.ensureConnected();
  expect(reported).toEqual([{ syncRevision: 2, authChanged: false }]);
  expect(connection.getState()).toMatchObject({ syncRevision: 2, authRevision: 2 });

  service.setEnvelope({ ...first, syncRevision: 3, authRevision: 3 });
  await vi.waitFor(() => expect(reported).toHaveLength(2));
  expect(reported[1]).toEqual({ syncRevision: 3, authChanged: true });
});

it("discards a stale fetch response overtaken by a newer submit", async () => {
  const first = await encryptedEnvelope("123456", [], 1);
  const service = await startTestService(undefined, first);
  const credentials = memoryCredentialStore(grantedCredential);
  const cache = memoryCacheStore({ envelope: first, cachedAt: 1_700_000_000_000 });
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let gateNextGet = false;
  const connection = createDesktopConnection({
    ...credentials.ports,
    ...cache.ports,
    serviceUrl: service.url,
    fetch: async (input, init) => {
      const shouldGate = gateNextGet && init?.method === undefined;
      if (shouldGate) {
        gateNextGet = false;
      }
      const response = await fetch(input, init);
      if (shouldGate) {
        await gate;
      }
      return response;
    },
  });
  connections.push(connection);

  await connection.init();
  await vi.waitFor(() => expect(connection.getState().status).toBe("connected"));

  gateNextGet = true;
  const refreshing = connection.ensureConnected();
  await vi.waitFor(() => expect(gateNextGet).toBe(false));

  const submitted = await connection.submit(first.vault);
  expect(submitted.ok).toBe(true);
  release();
  await refreshing;

  expect(cache.stored()?.envelope.syncRevision).toBe(2);
  expect(connection.getState().syncRevision).toBe(2);
});
