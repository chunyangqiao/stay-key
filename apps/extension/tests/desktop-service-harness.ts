import { once } from "node:events";
import { createServer } from "node:http";

import { createVaultService, encryptVaultPayload } from "@stay-key/core";
import {
  SYNC_COUNTER_OPERATION_HEADER,
  SYNC_PROTOCOL_VERSION,
  SYNC_SERVICE_PATHS,
  SYNC_VAULT_RESET_HEADER,
  parseSyncEnvelope,
} from "@stay-key/protocol";
import { WebSocketServer } from "ws";

import type { PersistedVault, VaultEntry } from "@stay-key/core";
import type { SyncEnvelope } from "@stay-key/protocol";
import type { IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import type { WebSocket } from "ws";

type PairingReply = { status: number; body: unknown };

type TestService = {
  url: string;
  pairings: string[];
  tokens: string[];
  migrations: unknown[];
  submissions: SyncEnvelope[];
  currentEnvelope(): SyncEnvelope | undefined;
  setEnvelope(envelope: SyncEnvelope, options?: { broadcast?: boolean }): void;
  resetVault(): void;
  sendEvent(event: unknown): void;
  revokePairing(): void;
  dropConnections(): void;
  stop(): Promise<void>;
};

const services: TestService[] = [];

export async function encryptedEnvelope(
  pin: string,
  entries: VaultEntry[] = [],
  syncRevision = 1,
): Promise<SyncEnvelope> {
  let stored: PersistedVault | undefined;
  const service = createVaultService({
    read: async () => stored,
    write: async (vault) => {
      stored = vault;
    },
    clear: async () => {
      stored = undefined;
    },
  });
  const { dek, vault } = await service.createVault({
    pin,
    recoveryQuestion: "First pet",
    recoveryAnswer: "Mochi the cat",
  });
  const withEntries =
    entries.length > 0
      ? ((await service.saveVaultPayload(dek, vault, { entries })) ?? vault)
      : vault;
  return {
    protocolVersion: SYNC_PROTOCOL_VERSION,
    syncRevision,
    authRevision: 1,
    vault: withEntries,
  };
}

/** A protocol-consistent remote edit: same key material, new encrypted payload, next revision. */
export async function remoteUpdate(
  base: SyncEnvelope,
  pin: string,
  entries: VaultEntry[],
  syncRevision: number,
): Promise<SyncEnvelope> {
  const reader = createVaultService({
    read: async () => base.vault,
    async write() {},
    async clear() {},
  });
  const unlocked = await reader.unlockWithPin(pin);
  if (!unlocked.ok) {
    throw new Error("expected the base envelope to unlock");
  }
  const vault = await encryptVaultPayload(unlocked.dek, base.vault, { entries });
  return { ...base, syncRevision, vault };
}

export async function startTestService(
  reply: (code: string) => PairingReply = () => ({
    status: 201,
    body: {
      clientId: "client-1",
      clientName: "Chrome 扩展",
      token: "token-1",
      pairedAt: 1_000,
    },
  }),
  initialEnvelope?: SyncEnvelope,
): Promise<TestService> {
  const pairings: string[] = [];
  const tokens: string[] = [];
  const migrations: unknown[] = [];
  const submissions: SyncEnvelope[] = [];
  const sockets = new Set<WebSocket>();
  let envelope = initialEnvelope;
  let resetRevision: { syncRevision: number; authRevision: number } | undefined;
  let revoked = false;
  let stopping: Promise<void> | undefined;
  const server = createServer((request, response) => {
    if (request.method === "GET" && request.url === SYNC_SERVICE_PATHS.envelope) {
      if (revoked || request.headers.authorization !== "Bearer token-1") {
        response.writeHead(401, { "content-type": "application/json" });
        response.end(JSON.stringify({ code: "not-paired" }));
        return;
      }
      if (envelope === undefined) {
        response
          .writeHead(204, resetRevision === undefined ? {} : { [SYNC_VAULT_RESET_HEADER]: "true" })
          .end();
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(envelope));
      return;
    }
    if (request.method === "PUT" && request.url === SYNC_SERVICE_PATHS.envelope) {
      if (revoked || request.headers.authorization !== "Bearer token-1") {
        response.writeHead(401, { "content-type": "application/json" });
        response.end(JSON.stringify({ code: "not-paired" }));
        return;
      }
      void (async () => {
        try {
          const raw = await readBody(request);
          const parsed = parseSyncEnvelope(JSON.parse(raw));
          if (!parsed.ok) {
            const status = parsed.error.code === "invalid-envelope" ? 400 : 426;
            response.writeHead(status, { "content-type": "application/json" });
            response.end(JSON.stringify(parsed.error));
            return;
          }
          const currentRevision = envelope?.syncRevision ?? resetRevision?.syncRevision ?? 0;
          const currentAuthRevision = envelope?.authRevision ?? resetRevision?.authRevision ?? 0;
          if (
            parsed.envelope.syncRevision !== currentRevision ||
            parsed.envelope.authRevision < currentAuthRevision
          ) {
            response.writeHead(409, { "content-type": "application/json" });
            response.end(
              JSON.stringify({
                code: "sync-conflict",
                expectedSyncRevision: parsed.envelope.syncRevision,
                currentSyncRevision: currentRevision,
              }),
            );
            return;
          }
          if (
            request.headers[SYNC_COUNTER_OPERATION_HEADER] !== undefined &&
            isCounterReset(parsed.envelope.vault) &&
            envelope !== undefined &&
            isCounterReset(envelope.vault)
          ) {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify(envelope));
            return;
          }
          const committed: SyncEnvelope = {
            ...parsed.envelope,
            syncRevision: currentRevision + 1,
          };
          submissions.push(parsed.envelope);
          envelope = committed;
          resetRevision = undefined;
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify(committed));
          const payload = JSON.stringify({
            protocolVersion: SYNC_PROTOCOL_VERSION,
            type: "envelope-updated",
            syncRevision: committed.syncRevision,
            authRevision: committed.authRevision,
          });
          for (const socket of sockets) {
            socket.send(payload);
          }
        } catch {
          response.writeHead(400).end();
        }
      })();
      return;
    }
    if (request.method === "POST" && request.url === SYNC_SERVICE_PATHS.migration) {
      void (async () => {
        try {
          const raw = await readBody(request);
          migrations.push(JSON.parse(raw));
          response.writeHead(202, { "content-type": "application/json" });
          response.end(JSON.stringify({ migrationId: "m-1", status: "pending" }));
        } catch {
          response.writeHead(400).end();
        }
      })();
      return;
    }
    if (request.method === "GET" && request.url?.startsWith(`${SYNC_SERVICE_PATHS.migration}/`)) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ migrationId: "m-1", status: "pending" }));
      return;
    }
    if (request.method !== "POST" || request.url !== SYNC_SERVICE_PATHS.pairing) {
      response.writeHead(404).end();
      return;
    }
    void (async () => {
      try {
        const raw = await readBody(request);
        const body = JSON.parse(raw) as { code: string };
        pairings.push(body.code);
        const result = reply(body.code);
        response.writeHead(result.status, { "content-type": "application/json" });
        response.end(JSON.stringify(result.body));
      } catch {
        response.writeHead(400).end();
      }
    })();
  });
  const events = new WebSocketServer({
    server,
    path: SYNC_SERVICE_PATHS.events,
    verifyClient(_info, done) {
      done(!revoked, revoked ? 401 : undefined);
    },
  });
  events.on("connection", (socket, request) => {
    const token = new URL(request.url ?? "/", "http://127.0.0.1").searchParams.get("token");
    tokens.push(token ?? "");
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.send(
      JSON.stringify({
        protocolVersion: SYNC_PROTOCOL_VERSION,
        type: resetRevision === undefined ? "ready" : "vault-reset",
        syncRevision: envelope?.syncRevision ?? resetRevision?.syncRevision ?? 0,
        authRevision: envelope?.authRevision ?? resetRevision?.authRevision ?? 0,
      }),
    );
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address() as AddressInfo;

  const service: TestService = {
    url: `http://127.0.0.1:${String(address.port)}`,
    pairings,
    tokens,
    migrations,
    submissions,
    currentEnvelope: () => envelope,
    revokePairing() {
      revoked = true;
      for (const socket of sockets) {
        socket.terminate();
      }
    },
    setEnvelope(next, options) {
      envelope = next;
      resetRevision = undefined;
      if (options?.broadcast === false) {
        return;
      }
      const payload = JSON.stringify({
        protocolVersion: SYNC_PROTOCOL_VERSION,
        type: "envelope-updated",
        syncRevision: next.syncRevision,
        authRevision: next.authRevision,
      });
      for (const socket of sockets) {
        socket.send(payload);
      }
    },
    resetVault() {
      resetRevision = {
        syncRevision: (envelope?.syncRevision ?? resetRevision?.syncRevision ?? 0) + 1,
        authRevision: (envelope?.authRevision ?? resetRevision?.authRevision ?? 0) + 1,
      };
      envelope = undefined;
      const payload = JSON.stringify({
        protocolVersion: SYNC_PROTOCOL_VERSION,
        type: "vault-reset",
        ...resetRevision,
      });
      for (const socket of sockets) {
        socket.send(payload);
      }
    },
    sendEvent(event) {
      const payload = JSON.stringify(event);
      for (const socket of sockets) {
        socket.send(payload);
      }
    },
    dropConnections() {
      for (const socket of sockets) {
        socket.terminate();
      }
    },
    stop() {
      stopping ??= (async () => {
        for (const socket of sockets) {
          socket.terminate();
        }
        await new Promise<void>((resolve) => events.close(() => resolve()));
        await new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
          server.closeAllConnections();
        });
      })();
      return stopping;
    },
  };
  services.push(service);
  return service;
}

export async function stopTestServices(): Promise<void> {
  while (services.length > 0) {
    await services.pop()?.stop();
  }
}

function isCounterReset(vault: PersistedVault): boolean {
  return (
    vault.masterFailCount === 0 &&
    vault.masterCooldownUntil === undefined &&
    vault.recoveryFailCount === 0 &&
    vault.recoveryCooldownUntil === undefined
  );
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
  }
  return Buffer.concat(chunks).toString("utf8");
}
