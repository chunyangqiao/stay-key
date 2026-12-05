import { createVaultService } from "@stay-key/core";
import { expect, vi } from "vitest";

import { chromeVaultStorage } from "../src/shared/vault/vault-storage";
import { createWebLocksStub } from "./web-locks-stub";

type MessageListener = (
  message: unknown,
  sender: unknown,
  sendResponse: (response: unknown) => void,
) => boolean;

export function createLocalVault(
  input: Parameters<ReturnType<typeof createVaultService>["createVault"]>[0],
) {
  return createVaultService(chromeVaultStorage).createVault(input);
}

export function installRuntime() {
  vi.resetModules();
  const listeners = new Set<MessageListener>();
  let local: Record<string, unknown> = {};
  let session: Record<string, unknown> = {};
  vi.stubGlobal("navigator", {
    clipboard: { writeText: vi.fn(async () => undefined), readText: vi.fn(async () => "") },
    locks: createWebLocksStub(),
  });
  vi.stubGlobal("chrome", {
    storage: {
      local: {
        get: async () => local,
        set: async (items: Record<string, unknown>) => {
          local = { ...local, ...items };
        },
        remove: async (key: string) => {
          delete local[key];
        },
      },
      session: {
        get: async () => session,
        set: async (items: Record<string, unknown>) => {
          session = { ...session, ...items };
        },
        remove: async (key: string) => {
          delete session[key];
        },
        onChanged: { addListener: () => undefined, removeListener: () => undefined },
      },
    },
    tabs: {
      query: async () => [{ url: "https://www.example.com/login" }],
      onActivated: { addListener: () => undefined },
      onUpdated: { addListener: () => undefined },
    },
    runtime: {
      getManifest: () => ({ version: "0.2.0", version_name: "0.2.0" }),
      onMessage: {
        addListener: (next: MessageListener) => listeners.add(next),
        removeListener: (next: MessageListener) => listeners.delete(next),
      },
      sendMessage: (message: unknown) =>
        new Promise((resolve, reject) => {
          let handled = false;
          for (const listener of listeners) {
            handled = listener(message, {}, resolve) || handled;
          }
          if (!handled) {
            reject(new Error("Message was not handled"));
          }
        }),
    },
  });
  return { local: () => local, session: () => session };
}

export async function connectClient(serviceUrl: string) {
  const { createChromeDesktopConnection } =
    await import("../src/shared/sync/chrome-desktop-connection");
  const { createChromeDesktopMigration } =
    await import("../src/shared/sync/chrome-desktop-migration");
  const { registerVaultMessages } = await import("../src/background/messages");
  const { createChromeStayKeyClient } = await import("../src/shared/stay-key-client");
  const connection = createChromeDesktopConnection(serviceUrl);
  const migration = createChromeDesktopMigration(serviceUrl);
  const unsubscribe = registerVaultMessages({ connection, migration });
  const client = createChromeStayKeyClient();
  await client.hydrate();
  return { client, connection, unsubscribe };
}

export async function pairedClient(serviceUrl: string) {
  const paired = await connectClient(serviceUrl);
  const { client } = paired;
  await expect(client.pairDesktop?.("ABCD2345")).resolves.toEqual({ ok: true });
  return paired;
}
