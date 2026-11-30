import path from "node:path";

import { createPreferencesStorage } from "@/main/preferences-storage";
import { createMemorySessionStorage } from "@/main/session-storage";
import { createFileVaultStorage } from "@/main/vault-storage";

import type { ClientHost, ClientHostPorts } from "@/main/client-host";
import type { StayKeyBridge } from "@/shared/client-messages";

export const onboarding = {
  pin: "123456",
  recoveryQuestion: "第一只宠物的名字",
  recoveryAnswer: "Mochi the cat",
};

export function hostPorts(dir: string, overrides: Partial<ClientHostPorts> = {}): ClientHostPorts {
  return {
    getAppInfo: () => ({
      version: "0.2.0",
      brandIconUrl: "/icon128.png",
      smallIconUrl: "/icon48.png",
    }),
    openExternalUrl: async () => undefined,
    copySecret: async () => undefined,
    selectEntryFileToOpen: async () => undefined,
    selectEntryFileToSave: async () => undefined,
    userDataDir: dir,
    vaultStorage: createFileVaultStorage(path.join(dir, "vault.json")),
    sessionStorage: createMemorySessionStorage(),
    preferences: createPreferencesStorage(path.join(dir, "preferences.json")),
    ...overrides,
  };
}

// Models the IPC boundary: requests reach the host and state events reach the renderer, as preload relays them.
export function loopbackBridge(host: ClientHost): StayKeyBridge {
  const listeners = new Set<(payload: unknown) => void>();
  host.subscribe((event) => {
    for (const listener of listeners) {
      listener(event);
    }
  });
  return {
    request: (request) => host.handle(request),
    onState(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
