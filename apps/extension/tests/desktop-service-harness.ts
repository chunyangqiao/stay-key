import { once } from "node:events";
import { createServer } from "node:http";

import { SYNC_SERVICE_PATHS } from "@stay-key/protocol";
import { WebSocketServer } from "ws";

import type { IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import type { WebSocket } from "ws";

export type PairingReply = { status: number; body: unknown };

export type TestService = {
  url: string;
  pairings: string[];
  tokens: string[];
  dropConnections(): void;
  stop(): Promise<void>;
};

const services: TestService[] = [];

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
): Promise<TestService> {
  const pairings: string[] = [];
  const tokens: string[] = [];
  const sockets = new Set<WebSocket>();
  const server = createServer((request, response) => {
    if (request.method !== "POST" || request.url !== SYNC_SERVICE_PATHS.pairing) {
      response.writeHead(404).end();
      return;
    }
    void readBody(request)
      .then((raw) => {
        const body = JSON.parse(raw) as { code: string };
        pairings.push(body.code);
        const result = reply(body.code);
        response.writeHead(result.status, { "content-type": "application/json" });
        response.end(JSON.stringify(result.body));
      })
      .catch(() => response.writeHead(400).end());
  });
  const events = new WebSocketServer({ server, path: SYNC_SERVICE_PATHS.events });
  events.on("connection", (socket, request) => {
    const token = new URL(request.url ?? "/", "http://127.0.0.1").searchParams.get("token");
    tokens.push(token ?? "");
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.send(JSON.stringify({ type: "ready", syncRevision: 0, authRevision: 0 }));
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address() as AddressInfo;

  const service: TestService = {
    url: `http://127.0.0.1:${String(address.port)}`,
    pairings,
    tokens,
    dropConnections() {
      for (const socket of sockets) {
        socket.terminate();
      }
    },
    async stop() {
      for (const socket of sockets) {
        socket.terminate();
      }
      await new Promise<void>((resolve) => events.close(() => resolve()));
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      });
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

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
  }
  return Buffer.concat(chunks).toString("utf8");
}
