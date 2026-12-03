import { createServer } from "node:http";

import {
  SYNC_PROTOCOL_VERSION,
  SYNC_PROTOCOL_VERSION_HEADER,
  SYNC_SERVICE_HOST,
  SYNC_SERVICE_PATHS,
  SYNC_VAULT_RESET_HEADER,
  SYNC_WEBSOCKET_PROTOCOL_VERSION_PARAM,
  SYNC_WEBSOCKET_TOKEN_PARAM,
  parseSyncEnvelope,
  parseSyncMigrationRequest,
  syncPairingRequestSchema,
} from "@stay-key/protocol";
import { WebSocket, WebSocketServer } from "ws";

import type { ClientCredentialStore } from "./client-credentials";
import type { EnvelopeState, EnvelopeStorage } from "./envelope-storage";
import type { MigrationManager } from "./migration";
import type { PairingManager } from "./pairing";
import type {
  MigrationStageError,
  NotPairedError,
  PairingError,
  SyncConflictError,
  SyncEnvelope,
  SyncEnvelopeParseError,
  SyncEvent,
  SyncMigrationRequest,
  SyncMigrationSubmission,
  SyncServiceHealth,
} from "@stay-key/protocol";
import type { IncomingMessage, ServerResponse } from "node:http";

const MAX_REQUEST_BYTES = 32 * 1024 * 1024;

const MALFORMED_ENVELOPE: SyncEnvelopeParseError = {
  code: "invalid-envelope",
  issues: [{ path: "", kind: "malformed" }],
};

export type SyncService = {
  readonly host: string;
  readonly port: number;
  stop: () => Promise<void>;
};

export type SyncServiceOptions = {
  storage: EnvelopeStorage;
  credentials: ClientCredentialStore;
  pairing: PairingManager;
  migrations: MigrationManager;
  serialize: <T>(action: () => Promise<T>) => Promise<T>;
  port: number;
};

type CommitResult = { ok: true; envelope: SyncEnvelope } | { ok: false; error: SyncConflictError };

export async function startSyncService(options: SyncServiceOptions): Promise<SyncService> {
  const { storage, credentials, pairing, migrations, serialize } = options;
  await credentials.init();

  function findAuthorizedClient(request: IncomingMessage) {
    const header = request.headers.authorization;
    if (typeof header !== "string") {
      return undefined;
    }
    const token = /^Bearer\s+(.+)$/i.exec(header)?.[1]?.trim();
    return token === undefined || token.length === 0 ? undefined : credentials.find(token);
  }

  function findEventsClient(request: IncomingMessage) {
    const url = new URL(request.url ?? "/", `http://${SYNC_SERVICE_HOST}`);
    const token = url.searchParams.get(SYNC_WEBSOCKET_TOKEN_PARAM);
    const protocolVersion = url.searchParams.get(SYNC_WEBSOCKET_PROTOCOL_VERSION_PARAM);
    if (token === null || protocolVersion !== String(SYNC_PROTOCOL_VERSION)) {
      return undefined;
    }
    return credentials.find(token);
  }

  function requestProtocolVersion(request: IncomingMessage): number {
    const value = Number(request.headers[SYNC_PROTOCOL_VERSION_HEADER]);
    return Number.isInteger(value) && value > 0 ? value : 0;
  }

  function hasSupportedProtocol(request: IncomingMessage): boolean {
    return requestProtocolVersion(request) === SYNC_PROTOCOL_VERSION;
  }

  function sendProtocolIncompatible(request: IncomingMessage, response: ServerResponse): void {
    sendJson(response, 426, {
      code: "protocol-incompatible",
      supportedProtocolVersion: SYNC_PROTOCOL_VERSION,
      receivedProtocolVersion: requestProtocolVersion(request),
    });
  }

  function sendEnvelope(
    request: IncomingMessage,
    response: ServerResponse,
    envelope: SyncEnvelope,
  ) {
    response.once("finish", () => {
      const client = findAuthorizedClient(request);
      if (client !== undefined) {
        pairing.recordSync(client.clientId, envelope.syncRevision);
      }
    });
    sendJson(response, 200, envelope);
  }

  async function commit(submitted: SyncEnvelope): Promise<CommitResult> {
    const current = await storage.readState();
    const currentRevision = current.syncRevision;
    const currentAuthRevision = current.authRevision;
    if (
      submitted.syncRevision !== currentRevision ||
      submitted.authRevision < currentAuthRevision
    ) {
      return {
        ok: false,
        error: {
          code: "sync-conflict",
          expectedSyncRevision: submitted.syncRevision,
          currentSyncRevision: currentRevision,
        },
      };
    }

    const next: SyncEnvelope = {
      protocolVersion: SYNC_PROTOCOL_VERSION,
      syncRevision: currentRevision + 1,
      authRevision: submitted.authRevision,
      vault: submitted.vault,
    };
    await storage.write(next);
    return { ok: true, envelope: next };
  }

  async function handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const pathname = new URL(request.url ?? "/", `http://${SYNC_SERVICE_HOST}`).pathname;

    if (pathname === SYNC_SERVICE_PATHS.health) {
      if (request.method !== "GET") {
        sendJson(response, 405, { code: "method-not-allowed" });
        return;
      }
      sendJson(response, 200, {
        protocolVersion: SYNC_PROTOCOL_VERSION,
      } satisfies SyncServiceHealth);
      return;
    }

    if (pathname === SYNC_SERVICE_PATHS.pairing) {
      if (request.method !== "POST") {
        sendJson(response, 405, { code: "method-not-allowed" });
        return;
      }
      let body: unknown;
      try {
        body = await readRequestBody(request);
      } catch {
        body = undefined;
      }
      const parsed = syncPairingRequestSchema.safeParse(body);
      if (!parsed.success) {
        sendJson(response, 400, { code: "pairing-request-invalid" });
        return;
      }
      const result = await pairing.redeem(parsed.data.code, parsed.data.clientName);
      if (!result.ok) {
        sendJson(response, pairingErrorStatus(result.error), result.error);
        return;
      }
      sendJson(response, 201, result.client);
      return;
    }

    if (pathname === SYNC_SERVICE_PATHS.migration) {
      if (request.method !== "POST") {
        sendJson(response, 405, { code: "method-not-allowed" });
        return;
      }
      if (findAuthorizedClient(request) === undefined) {
        sendJson(response, 401, { code: "not-paired" });
        return;
      }
      if (!hasSupportedProtocol(request)) {
        sendProtocolIncompatible(request, response);
        return;
      }
      const parsed = await parseMigrationRequest(request);
      if (!parsed.ok) {
        sendJson(response, errorStatus(parsed.error), parsed.error);
        return;
      }
      const client = findAuthorizedClient(request);
      if (client === undefined) {
        sendJson(response, 401, { code: "not-paired" });
        return;
      }
      const staged = await migrations.stage(
        { clientId: client.clientId, clientName: client.clientName, vault: parsed.request.vault },
        () => findAuthorizedClient(request) !== undefined,
      );
      if (!staged.ok) {
        sendJson(response, migrationErrorStatus(staged.error), staged.error);
        return;
      }
      sendJson(response, 202, {
        migrationId: staged.migrationId,
        status: "pending",
      } satisfies SyncMigrationSubmission);
      return;
    }

    if (pathname.startsWith(`${SYNC_SERVICE_PATHS.migration}/`)) {
      if (request.method !== "GET") {
        sendJson(response, 405, { code: "method-not-allowed" });
        return;
      }
      if (findAuthorizedClient(request) === undefined) {
        sendJson(response, 401, { code: "not-paired" });
        return;
      }
      if (!hasSupportedProtocol(request)) {
        sendProtocolIncompatible(request, response);
        return;
      }
      let migrationId: string;
      try {
        migrationId = decodeURIComponent(pathname.slice(SYNC_SERVICE_PATHS.migration.length + 1));
      } catch {
        sendJson(response, 404, { code: "migration-not-found" });
        return;
      }
      const status = migrations.status(migrationId);
      if (status === undefined) {
        sendJson(response, 404, { code: "migration-not-found" });
        return;
      }
      sendJson(response, 200, { migrationId, ...status });
      return;
    }

    if (pathname === SYNC_SERVICE_PATHS.envelope) {
      if (findAuthorizedClient(request) === undefined) {
        sendJson(response, 401, { code: "not-paired" });
        return;
      }
      if (!hasSupportedProtocol(request)) {
        sendProtocolIncompatible(request, response);
        return;
      }

      if (request.method === "GET") {
        await serialize(async () => {
          const state = await storage.readState();
          const envelope = state.reset ? undefined : await storage.read();
          const client = findAuthorizedClient(request);
          if (client === undefined) {
            sendJson(response, 401, { code: "not-paired" });
          } else if (envelope === undefined) {
            pairing.setSyncRevision(state.syncRevision);
            sendEmpty(response, 204, state.reset);
          } else {
            pairing.setSyncRevision(envelope.syncRevision);
            sendEnvelope(request, response, envelope);
          }
        });
        return;
      }

      if (request.method === "PUT") {
        const parsed = await parseRequest(request);
        if (!parsed.ok) {
          sendJson(response, errorStatus(parsed.error), parsed.error);
          return;
        }
        await serialize(async () => {
          const client = findAuthorizedClient(request);
          if (client === undefined) {
            sendJson(response, 401, { code: "not-paired" });
            return;
          }
          const result = await commit(parsed.envelope);
          if (!result.ok) {
            sendJson(response, 409, result.error);
            return;
          }
          sendEnvelope(request, response, result.envelope);
        });
        return;
      }

      sendJson(response, 405, { code: "method-not-allowed" });
      return;
    }

    sendJson(response, 404, { code: "not-found" });
  }

  const server = createServer((request, response) => {
    void handleRequest(request, response).catch(() => {
      if (!response.headersSent) {
        sendJson(response, 500, { code: "service-unavailable" });
      } else {
        response.destroy();
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, SYNC_SERVICE_HOST, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address();
  if (address === null || typeof address === "string") {
    server.close();
    throw new Error("同步服务未能获取监听地址。");
  }

  const eventClients = new Map<WebSocket, string>();
  const events = new WebSocketServer({
    server,
    path: SYNC_SERVICE_PATHS.events,
    verifyClient(info, done) {
      const url = new URL(info.req.url ?? "/", `http://${SYNC_SERVICE_HOST}`);
      const protocolVersion = url.searchParams.get(SYNC_WEBSOCKET_PROTOCOL_VERSION_PARAM);
      if (protocolVersion !== String(SYNC_PROTOCOL_VERSION)) {
        done(false, 426);
        return;
      }
      const authorized = findEventsClient(info.req) !== undefined;
      done(authorized, authorized ? undefined : 401);
    },
  });

  events.on("connection", (socket, request) => {
    const client = findEventsClient(request);
    if (client === undefined) {
      socket.terminate();
      return;
    }
    eventClients.set(socket, client.clientId);
    const disconnect = pairing.clientConnected(client.clientId);
    socket.once("close", () => {
      eventClients.delete(socket);
      disconnect();
    });
    void serialize(async () => {
      const state = await storage.readState();
      if (socket.readyState === WebSocket.OPEN) {
        const event: SyncEvent = {
          protocolVersion: SYNC_PROTOCOL_VERSION,
          type: state.reset ? "vault-reset" : "ready",
          syncRevision: state.syncRevision,
          authRevision: state.authRevision,
        };
        pairing.setSyncRevision(state.syncRevision);
        socket.send(JSON.stringify(event));
      }
    }).catch(() => socket.close());
  });

  const unsubscribeRevocation = pairing.subscribeRevocation((clientId) => {
    migrations.cancelForClient(clientId);
    for (const [socket, owner] of eventClients) {
      if (owner === clientId) {
        socket.terminate();
      }
    }
  });

  function broadcast(event: SyncEvent): void {
    const payload = JSON.stringify(event);
    for (const client of events.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    }
  }

  const unsubscribeStorage = storage.subscribe((envelope) => {
    pairing.setSyncRevision(envelope.syncRevision);
    broadcast({
      protocolVersion: SYNC_PROTOCOL_VERSION,
      type: "envelope-updated",
      syncRevision: envelope.syncRevision,
      authRevision: envelope.authRevision,
    });
  });

  const unsubscribeReset = storage.subscribeReset((state: EnvelopeState) => {
    pairing.setSyncRevision(state.syncRevision);
    broadcast({
      protocolVersion: SYNC_PROTOCOL_VERSION,
      type: "vault-reset",
      syncRevision: state.syncRevision,
      authRevision: state.authRevision,
    });
  });

  let stopped: Promise<void> | undefined;
  return {
    host: address.address,
    port: address.port,
    stop() {
      stopped ??= (async () => {
        unsubscribeStorage();
        unsubscribeReset();
        unsubscribeRevocation();
        for (const client of events.clients) {
          client.terminate();
        }
        await new Promise<void>((resolve) => {
          events.close(() => resolve());
        });
        await new Promise<void>((resolve, reject) => {
          server.close((error) => {
            if (error) {
              reject(error);
            } else {
              resolve();
            }
          });
          server.closeAllConnections();
        });
        await credentials.waitForWrites();
      })();
      return stopped;
    },
  };
}

async function parseRequest(
  request: IncomingMessage,
): Promise<{ ok: true; envelope: SyncEnvelope } | { ok: false; error: SyncEnvelopeParseError }> {
  let body: unknown;
  try {
    body = await readRequestBody(request);
  } catch {
    return { ok: false, error: MALFORMED_ENVELOPE };
  }
  return parseSyncEnvelope(body);
}

async function parseMigrationRequest(
  request: IncomingMessage,
): Promise<
  { ok: true; request: SyncMigrationRequest } | { ok: false; error: SyncEnvelopeParseError }
> {
  let body: unknown;
  try {
    body = await readRequestBody(request);
  } catch {
    return { ok: false, error: MALFORMED_ENVELOPE };
  }
  return parseSyncMigrationRequest(body);
}

async function readRequestBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    size += buffer.length;
    if (size > MAX_REQUEST_BYTES) {
      throw new Error("request-too-large");
    }
    chunks.push(buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function errorStatus(error: SyncEnvelopeParseError): number {
  switch (error.code) {
    case "invalid-envelope":
      return 400;
    case "protocol-incompatible":
    case "vault-version-incompatible":
      return 426;
  }
}

function migrationErrorStatus(error: MigrationStageError | NotPairedError): number {
  if (error.code === "not-paired") {
    return 401;
  }
  switch (error.code) {
    case "migration-busy":
      return 409;
    case "vault-integrity-invalid":
      return 400;
    case "invalid-envelope":
    case "protocol-incompatible":
    case "vault-version-incompatible":
      return errorStatus(error);
  }
}

function pairingErrorStatus(error: PairingError): number {
  switch (error.code) {
    case "pairing-request-invalid":
      return 400;
    case "pairing-unavailable":
      return 503;
    case "pairing-code-invalid":
    case "pairing-code-expired":
    case "pairing-code-used":
      return 401;
  }
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
  });
  response.end(payload);
}

function sendEmpty(response: ServerResponse, status: number, reset: boolean): void {
  response.writeHead(status, {
    "cache-control": "no-store",
    ...(reset ? { [SYNC_VAULT_RESET_HEADER]: "true" } : {}),
  });
  response.end();
}
