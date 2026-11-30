import { afterEach, expect, it, vi } from "vitest";

import { createDesktopConnection } from "../src/shared/sync/desktop-connection";
import { startTestService, stopTestServices } from "./desktop-service-harness";

import type { DesktopCredential } from "../src/shared/sync/desktop-credential";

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
