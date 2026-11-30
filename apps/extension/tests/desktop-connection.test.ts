import { afterEach, expect, it, vi } from "vitest";

import { createDesktopConnection } from "../src/shared/sync/desktop-connection";
import { encryptedEnvelope, startTestService, stopTestServices } from "./desktop-service-harness";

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
