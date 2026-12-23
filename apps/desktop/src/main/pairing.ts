import { randomBytes, randomUUID } from "node:crypto";

import { createSerialQueue } from "@stay-key/core";
import {
  PAIRING_CODE_ALPHABET,
  PAIRING_CODE_LENGTH,
  PAIRING_CODE_TTL_MS,
  isPairingCode,
  normalizePairingCode,
} from "@stay-key/protocol";

import { equalSecrets } from "./secure-equal";

import type { ClientCredentialStore, PairedClient } from "./client-credentials";
import type { PairingError, PairingUnavailableError, SyncPairingResult } from "@stay-key/protocol";
import type { PairingState } from "@stay-key/ui/client";

const MAX_PAIRING_CODE_ATTEMPTS = 5;
const DEFAULT_PAIRED_CLIENT_NAME = "Chrome 扩展";

type PairingCode = {
  value: string;
  expiresAt: number;
};

type CreatePairingCodeResult =
  | { ok: true; code: PairingCode }
  | { ok: false; error: PairingUnavailableError };

type RedeemPairingResult =
  | { ok: true; client: SyncPairingResult }
  | { ok: false; error: PairingError };

export type PairingManager = {
  createCode(): CreatePairingCodeResult;
  clearCode(): void;
  setServiceAvailable(available: boolean): void;
  redeem(code: string, clientName?: string): Promise<RedeemPairingResult>;
  renameClient(clientId: string, clientName: string): Promise<boolean>;
  revokeClient(clientId: string): Promise<boolean>;
  clientConnected(clientId: string): () => void;
  recordSync(clientId: string, revision: number): void;
  getSyncRevision(clientId: string): number | undefined;
  setSyncRevision(revision: number | undefined): void;
  snapshot(): PairingState;
  subscribe(listener: () => void): () => void;
  subscribeRevocation(listener: (clientId: string) => void): () => void;
};

type PairingManagerOptions = {
  credentials: ClientCredentialStore;
  now?: () => number;
  createId?: () => string;
  createToken?: () => string;
  createCode?: () => string;
};

type ActiveCode = {
  value: string;
  expiresAt: number;
  attempts: number;
};

export function createPairingManager(options: PairingManagerOptions): PairingManager {
  const { credentials } = options;
  const now = options.now ?? Date.now;
  const createId = options.createId ?? randomUUID;
  const createToken = options.createToken ?? (() => `sk_${randomBytes(32).toString("base64url")}`);
  const createCode = options.createCode ?? generatePairingCode;
  const serialize = createSerialQueue();
  const listeners = new Set<() => void>();
  const revocationListeners = new Set<(clientId: string) => void>();
  const connections = new Map<string, number>();
  const syncedRevisions = new Map<string, number>();
  let syncRevision: number | undefined;
  let active: ActiveCode | undefined;
  let serviceAvailable = true;
  const redeemedCodes = new Set<string>();

  function notify(): void {
    for (const listener of listeners) {
      listener();
    }
  }

  function unavailable(): { ok: false; error: PairingUnavailableError } {
    return { ok: false, error: { code: "pairing-unavailable" } };
  }

  function updateClientMetadata(
    clientId: string,
    changes: Parameters<ClientCredentialStore["update"]>[1],
    failureMessage: string,
  ): void {
    void (async () => {
      try {
        if (await credentials.update(clientId, changes)) {
          notify();
        }
      } catch (error) {
        console.error(failureMessage, error);
      }
    })();
  }

  return {
    createCode() {
      if (!serviceAvailable || !credentials.isAvailable()) {
        return unavailable();
      }
      const value = createCode();
      const code = { value, expiresAt: now() + PAIRING_CODE_TTL_MS };
      active = { ...code, attempts: 0 };
      notify();
      return { ok: true, code };
    },
    clearCode() {
      active = undefined;
    },
    setServiceAvailable(available) {
      if (serviceAvailable === available) {
        return;
      }
      serviceAvailable = available;
      if (!available) {
        active = undefined;
      }
      notify();
    },
    redeem(rawCode, clientName) {
      return serialize(async (): Promise<RedeemPairingResult> => {
        if (!serviceAvailable || !credentials.isAvailable()) {
          return unavailable();
        }

        const code = normalizePairingCode(rawCode);
        if (redeemedCodes.has(code)) {
          return { ok: false, error: { code: "pairing-code-used" } };
        }
        if (active === undefined || !isPairingCode(code)) {
          return { ok: false, error: { code: "pairing-code-invalid" } };
        }
        if (now() >= active.expiresAt) {
          active = undefined;
          return { ok: false, error: { code: "pairing-code-expired" } };
        }
        if (!equalSecrets(active.value, code)) {
          active.attempts += 1;
          if (active.attempts >= MAX_PAIRING_CODE_ATTEMPTS) {
            active = undefined;
          }
          return { ok: false, error: { code: "pairing-code-invalid" } };
        }

        active = undefined;
        const paired: PairedClient = {
          clientId: createId(),
          clientName: clientName?.trim() || DEFAULT_PAIRED_CLIENT_NAME,
          token: createToken(),
          pairedAt: now(),
        };
        try {
          await credentials.add(paired);
        } catch {
          return unavailable();
        }
        redeemedCodes.add(code);
        notify();
        return { ok: true, client: paired };
      });
    },
    async renameClient(clientId, clientName) {
      if (!(await credentials.update(clientId, { clientName }))) {
        return false;
      }
      notify();
      return true;
    },
    async revokeClient(clientId) {
      if (!(await credentials.remove(clientId))) {
        return false;
      }
      connections.delete(clientId);
      syncedRevisions.delete(clientId);
      for (const listener of revocationListeners) {
        listener(clientId);
      }
      notify();
      return true;
    },
    clientConnected(clientId) {
      connections.set(clientId, (connections.get(clientId) ?? 0) + 1);
      notify();
      updateClientMetadata(
        clientId,
        { lastConnectedAt: now() },
        "Could not save paired client connection time.",
      );
      return () => {
        const count = connections.get(clientId);
        if (count === undefined) {
          return;
        }
        if (count === 1) {
          connections.delete(clientId);
          notify();
        } else {
          connections.set(clientId, count - 1);
        }
      };
    },
    recordSync(clientId, revision) {
      const advanced = (syncedRevisions.get(clientId) ?? -1) < revision;
      if (advanced) {
        syncedRevisions.set(clientId, revision);
        notify();
      }
      updateClientMetadata(
        clientId,
        { lastSyncedAt: now() },
        "Could not save paired client synchronization time.",
      );
    },
    getSyncRevision(clientId) {
      return syncedRevisions.get(clientId);
    },
    setSyncRevision(revision) {
      if (syncRevision !== revision) {
        syncRevision = revision;
        notify();
      }
    },
    snapshot() {
      return {
        serviceAvailable,
        credentialStorageAvailable: credentials.isAvailable(),
        code:
          active === undefined ? undefined : { value: active.value, expiresAt: active.expiresAt },
        clients: credentials.list().map((client) => ({
          ...client,
          connected: connections.has(client.clientId),
          syncStatus:
            syncRevision === undefined
              ? "no-vault"
              : syncedRevisions.get(client.clientId) === syncRevision
                ? "up-to-date"
                : "pending",
        })),
      };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    subscribeRevocation(listener) {
      revocationListeners.add(listener);
      return () => {
        revocationListeners.delete(listener);
      };
    },
  };
}

function generatePairingCode(): string {
  const bytes = randomBytes(PAIRING_CODE_LENGTH);
  let code = "";
  for (const byte of bytes) {
    code = `${code}${PAIRING_CODE_ALPHABET[byte % PAIRING_CODE_ALPHABET.length]}`;
  }
  return code;
}
