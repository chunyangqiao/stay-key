import { createServer } from "node:http";

import {
  SYNC_PROTOCOL_VERSION,
  SYNC_SERVICE_HOST,
  SYNC_SERVICE_PATHS,
  parseSyncEnvelope,
} from "@stay-key/protocol";
import { WebSocket, WebSocketServer } from "ws";

import { createSerialQueue } from "./serial-queue";

import type { IncomingMessage, ServerResponse } from "node:http";
import type { EnvelopeStorage } from "./envelope-storage";
import type {
  SyncConflictError,
  SyncEnvelope,
  SyncEnvelopeParseError,
  SyncEvent,
  SyncServiceHealth,
} from "@stay-key/protocol";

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
  port: number;
};

type CommitResult = { ok: true; envelope: SyncEnvelope } | { ok: false; error: SyncConflictError };

export async function startSyncService(options: SyncServiceOptions): Promise<SyncService> {
  const { storage } = options;
  const serialize = createSerialQueue();

  async function commit(submitted: SyncEnvelope): Promise<CommitResult> {
    const current = await storage.read();
    const currentRevision = current?.syncRevision ?? 0;
    if (submitted.syncRevision !== currentRevision) {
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
    broadcast(next);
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

    if (pathname === SYNC_SERVICE_PATHS.envelope) {
      if (request.method === "GET") {
        const envelope = await serialize(() => storage.read());
        if (envelope === undefined) {
          sendEmpty(response, 204);
          return;
        }
        sendJson(response, 200, envelope);
        return;
      }

      if (request.method === "PUT") {
        const parsed = await parseRequest(request);
        if (!parsed.ok) {
          sendJson(response, errorStatus(parsed.error), parsed.error);
          return;
        }
        const result = await serialize(() => commit(parsed.envelope));
        if (!result.ok) {
          sendJson(response, 409, result.error);
          return;
        }
        sendJson(response, 200, result.envelope);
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

  const events = new WebSocketServer({ server, path: SYNC_SERVICE_PATHS.events });

  events.on("connection", (client) => {
    void serialize(() => storage.read())
      .then((envelope) => {
        const event: SyncEvent = {
          type: "ready",
          syncRevision: envelope?.syncRevision ?? 0,
          authRevision: envelope?.authRevision ?? 0,
        };
        client.send(JSON.stringify(event));
      })
      .catch(() => client.close());
  });

  function broadcast(envelope: SyncEnvelope): void {
    const payload = JSON.stringify({
      type: "envelope-updated",
      syncRevision: envelope.syncRevision,
      authRevision: envelope.authRevision,
    } satisfies SyncEvent);
    for (const client of events.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    }
  }

  let stopped: Promise<void> | undefined;
  return {
    host: address.address,
    port: address.port,
    stop() {
      stopped ??= (async () => {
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

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
  });
  response.end(payload);
}

function sendEmpty(response: ServerResponse, status: number): void {
  response.writeHead(status, { "cache-control": "no-store" });
  response.end();
}
