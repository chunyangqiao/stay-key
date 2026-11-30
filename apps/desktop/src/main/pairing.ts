import { randomBytes, randomUUID } from "node:crypto";

import {
  PAIRING_CODE_ALPHABET,
  PAIRING_CODE_LENGTH,
  PAIRING_CODE_TTL_MS,
  isPairingCode,
  normalizePairingCode,
} from "@stay-key/protocol";

import { equalSecrets } from "./secure-equal";
import { createSerialQueue } from "./serial-queue";

import type {
  ClientCredentialStore,
  PairedClient,
  PairedClientSummary,
} from "./client-credentials";
import type { PairingError, PairingUnavailableError, SyncPairingResult } from "@stay-key/protocol";

const MAX_PAIRING_CODE_ATTEMPTS = 5;
const DEFAULT_PAIRED_CLIENT_NAME = "Chrome 扩展";

export type PairingCode = {
  value: string;
  expiresAt: number;
};

export type PairingSnapshot = {
  serviceAvailable: boolean;
  credentialStorageAvailable: boolean;
  code?: PairingCode;
  clients: PairedClientSummary[];
};

export type CreatePairingCodeResult =
  | { ok: true; code: PairingCode }
  | { ok: false; error: PairingUnavailableError };

export type RedeemPairingResult =
  | { ok: true; client: SyncPairingResult }
  | { ok: false; error: PairingError };

export type PairingManager = {
  createCode(): CreatePairingCodeResult;
  clearCode(): void;
  setServiceAvailable(available: boolean): void;
  redeem(code: string, clientName?: string): Promise<RedeemPairingResult>;
  snapshot(): PairingSnapshot;
  subscribe(listener: () => void): () => void;
};

export type PairingManagerOptions = {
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
    snapshot() {
      return {
        serviceAvailable,
        credentialStorageAvailable: credentials.isAvailable(),
        code:
          active === undefined ? undefined : { value: active.value, expiresAt: active.expiresAt },
        clients: credentials.list(),
      };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

function generatePairingCode(): string {
  const bytes = randomBytes(PAIRING_CODE_LENGTH);
  let code = "";
  for (const byte of bytes) {
    code += PAIRING_CODE_ALPHABET[byte % PAIRING_CODE_ALPHABET.length];
  }
  return code;
}
