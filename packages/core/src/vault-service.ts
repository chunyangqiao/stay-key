import { z } from "zod";

import { decodeUtf8, encodeUtf8, fromBase64, toBase64 } from "./bytes";
import {
  COOLDOWN_MS,
  DEFAULT_CLIPBOARD_CLEAR_MS,
  DEFAULT_CURRENT_SITE_SEGMENT_ENABLED,
  DEFAULT_IDLE_LOCK_MS,
  DEFAULT_LIST_MASK_ENABLED,
  isValidMasterPin,
  MAX_FAILED_ATTEMPTS,
  RECOVERY_ANSWER_MIN_LENGTH,
} from "./constants";
import {
  createSalt,
  decryptAesGcm,
  deriveAesKey,
  encryptAesGcm,
  generateDek,
  unwrapDek,
  wrapDek,
} from "./crypto";

import type {
  CipherBlob,
  PersistedVault,
  VaultPayload,
  VaultSettings,
  VaultStorage,
} from "./vault-types";

const masterPinSchema = z.string().refine(isValidMasterPin, "请输入 6 位数字主密码。");

const recoveryAnswerSchema = z
  .string()
  .min(RECOVERY_ANSWER_MIN_LENGTH, "答案长度不足，请加长后再试。");

export type UnlockResult =
  | { ok: true; dek: CryptoKey; vault: PersistedVault; payload: VaultPayload }
  | {
      ok: false;
      reason: "wrong-secret" | "cooldown" | "missing-vault";
      remainingAttempts?: number;
      cooldownUntil?: number;
      vault?: PersistedVault;
    };

function blobToStored(blob: { iv: Uint8Array; ciphertext: Uint8Array }): CipherBlob {
  return {
    iv: toBase64(blob.iv),
    ciphertext: toBase64(blob.ciphertext),
  };
}

function storedToBlob(blob: CipherBlob): { iv: Uint8Array; ciphertext: Uint8Array } {
  return {
    iv: fromBase64(blob.iv),
    ciphertext: fromBase64(blob.ciphertext),
  };
}

function emptyPayload(): VaultPayload {
  return { entries: [] };
}

/** Validates and trims the recovery question; throws a user-facing message when invalid. */
function parseRecoveryCredentials(
  recoveryQuestion: string,
  recoveryAnswer: string,
): { question: string } {
  const question = recoveryQuestion.trim();
  if (question.length === 0) {
    throw new Error("请填写安全提示问题。");
  }

  recoveryAnswerSchema.parse(recoveryAnswer);

  const normalizedQuestion = question.toLowerCase();
  const normalizedAnswer = recoveryAnswer.trim().toLowerCase();
  if (
    normalizedAnswer.length > 0 &&
    (normalizedQuestion.includes(normalizedAnswer) || normalizedAnswer.includes(normalizedQuestion))
  ) {
    throw new Error("答案请勿与提示问题过于相似。");
  }

  return { question };
}

export async function loadVaultPayload(
  dek: CryptoKey,
  vault: PersistedVault,
): Promise<VaultPayload> {
  const blob = storedToBlob(vault.payload);
  const bytes = await decryptAesGcm(dek, blob.iv, blob.ciphertext);
  return JSON.parse(decodeUtf8(bytes)) as VaultPayload;
}

export function createVaultService(storage: VaultStorage, now: () => number = Date.now) {
  function isCoolingDown(until: number | undefined): boolean {
    return until !== undefined && until > now();
  }

  async function recordMasterFailure(vault: PersistedVault): Promise<PersistedVault> {
    const masterFailCount = vault.masterFailCount + 1;
    const next: PersistedVault = {
      ...vault,
      masterFailCount,
      masterCooldownUntil:
        masterFailCount >= MAX_FAILED_ATTEMPTS ? now() + COOLDOWN_MS : vault.masterCooldownUntil,
    };
    await storage.write(next);
    return next;
  }

  async function recordRecoveryFailure(vault: PersistedVault): Promise<PersistedVault> {
    const recoveryFailCount = vault.recoveryFailCount + 1;
    const next: PersistedVault = {
      ...vault,
      recoveryFailCount,
      recoveryCooldownUntil:
        recoveryFailCount >= MAX_FAILED_ATTEMPTS
          ? now() + COOLDOWN_MS
          : vault.recoveryCooldownUntil,
    };
    await storage.write(next);
    return next;
  }

  return {
    async vaultExists(): Promise<boolean> {
      return (await storage.read()) !== undefined;
    },

    async createVault(input: {
      masterPassword: string;
      recoveryQuestion: string;
      recoveryAnswer: string;
    }): Promise<{ dek: CryptoKey; vault: PersistedVault }> {
      masterPinSchema.parse(input.masterPassword);
      const { question } = parseRecoveryCredentials(input.recoveryQuestion, input.recoveryAnswer);

      const dek = await generateDek();
      const masterSalt = createSalt();
      const recoverySalt = createSalt();
      const masterKek = await deriveAesKey(input.masterPassword, masterSalt);
      const recoveryKek = await deriveAesKey(input.recoveryAnswer, recoverySalt);

      const wrappedByMaster = blobToStored(await wrapDek(masterKek, dek));
      const wrappedByRecovery = blobToStored(await wrapDek(recoveryKek, dek));
      const payloadBytes = encodeUtf8(JSON.stringify(emptyPayload()));
      const encryptedPayload = blobToStored(await encryptAesGcm(dek, payloadBytes));

      const vault: PersistedVault = {
        version: 1,
        masterSalt: toBase64(masterSalt),
        recoverySalt: toBase64(recoverySalt),
        recoveryQuestion: question,
        wrappedDekByMaster: wrappedByMaster,
        wrappedDekByRecovery: wrappedByRecovery,
        payload: encryptedPayload,
        masterFailCount: 0,
        masterCooldownUntil: undefined,
        recoveryFailCount: 0,
        recoveryCooldownUntil: undefined,
        settings: {
          idleLockMs: DEFAULT_IDLE_LOCK_MS,
          clipboardClearMs: DEFAULT_CLIPBOARD_CLEAR_MS,
          listMaskEnabled: DEFAULT_LIST_MASK_ENABLED,
          currentSiteSegmentEnabled: DEFAULT_CURRENT_SITE_SEGMENT_ENABLED,
        },
      };

      await storage.write(vault);
      return { dek, vault };
    },

    async unlockWithMasterPassword(masterPassword: string): Promise<UnlockResult> {
      const vault = await storage.read();
      if (!vault) {
        return { ok: false, reason: "missing-vault" };
      }

      if (isCoolingDown(vault.masterCooldownUntil)) {
        return {
          ok: false,
          reason: "cooldown",
          cooldownUntil: vault.masterCooldownUntil,
          vault,
        };
      }

      try {
        const kek = await deriveAesKey(masterPassword, fromBase64(vault.masterSalt));
        const wrapped = storedToBlob(vault.wrappedDekByMaster);
        const dek = await unwrapDek(kek, wrapped.iv, wrapped.ciphertext);
        const payload = await loadVaultPayload(dek, vault);
        const cleared: PersistedVault = {
          ...vault,
          masterFailCount: 0,
          masterCooldownUntil: undefined,
        };
        await storage.write(cleared);
        return { ok: true, dek, vault: cleared, payload };
      } catch {
        const failed = await recordMasterFailure(vault);
        if (isCoolingDown(failed.masterCooldownUntil)) {
          return {
            ok: false,
            reason: "cooldown",
            cooldownUntil: failed.masterCooldownUntil,
            vault: failed,
          };
        }
        return {
          ok: false,
          reason: "wrong-secret",
          remainingAttempts: Math.max(0, MAX_FAILED_ATTEMPTS - failed.masterFailCount),
          vault: failed,
        };
      }
    },

    async unlockWithRecoveryAnswer(answer: string): Promise<UnlockResult> {
      const vault = await storage.read();
      if (!vault) {
        return { ok: false, reason: "missing-vault" };
      }

      if (isCoolingDown(vault.recoveryCooldownUntil)) {
        return {
          ok: false,
          reason: "cooldown",
          cooldownUntil: vault.recoveryCooldownUntil,
          vault,
        };
      }

      try {
        const kek = await deriveAesKey(answer, fromBase64(vault.recoverySalt));
        const wrapped = storedToBlob(vault.wrappedDekByRecovery);
        const dek = await unwrapDek(kek, wrapped.iv, wrapped.ciphertext);
        const payload = await loadVaultPayload(dek, vault);
        const cleared: PersistedVault = {
          ...vault,
          recoveryFailCount: 0,
          recoveryCooldownUntil: undefined,
          masterFailCount: 0,
          masterCooldownUntil: undefined,
        };
        await storage.write(cleared);
        return { ok: true, dek, vault: cleared, payload };
      } catch {
        const failed = await recordRecoveryFailure(vault);
        if (isCoolingDown(failed.recoveryCooldownUntil)) {
          return {
            ok: false,
            reason: "cooldown",
            cooldownUntil: failed.recoveryCooldownUntil,
            vault: failed,
          };
        }
        return {
          ok: false,
          reason: "wrong-secret",
          remainingAttempts: Math.max(0, MAX_FAILED_ATTEMPTS - failed.recoveryFailCount),
          vault: failed,
        };
      }
    },

    async resetMasterPassword(
      input: { dek: CryptoKey; vault: PersistedVault; masterPassword: string },
      stillCurrent: () => boolean = () => true,
    ): Promise<PersistedVault | undefined> {
      masterPinSchema.parse(input.masterPassword);

      const masterSalt = createSalt();
      const masterKek = await deriveAesKey(input.masterPassword, masterSalt);
      const wrappedByMaster = blobToStored(await wrapDek(masterKek, input.dek));

      if (!stillCurrent()) {
        return undefined;
      }
      const next: PersistedVault = {
        ...input.vault,
        masterSalt: toBase64(masterSalt),
        wrappedDekByMaster: wrappedByMaster,
        masterFailCount: 0,
        masterCooldownUntil: undefined,
      };
      await storage.write(next);
      return next;
    },

    async updateRecoveryCredentials(
      input: {
        dek: CryptoKey;
        vault: PersistedVault;
        recoveryQuestion: string;
        recoveryAnswer: string;
      },
      stillCurrent: () => boolean = () => true,
    ): Promise<PersistedVault | undefined> {
      const { question } = parseRecoveryCredentials(input.recoveryQuestion, input.recoveryAnswer);

      const recoverySalt = createSalt();
      const recoveryKek = await deriveAesKey(input.recoveryAnswer, recoverySalt);
      const wrappedByRecovery = blobToStored(await wrapDek(recoveryKek, input.dek));

      if (!stillCurrent()) {
        return undefined;
      }
      const next: PersistedVault = {
        ...input.vault,
        recoverySalt: toBase64(recoverySalt),
        recoveryQuestion: question,
        wrappedDekByRecovery: wrappedByRecovery,
        recoveryFailCount: 0,
        recoveryCooldownUntil: undefined,
      };
      await storage.write(next);
      return next;
    },

    async readRecoveryQuestion(): Promise<string | undefined> {
      return (await storage.read())?.recoveryQuestion;
    },

    /** Returns undefined, leaving the stored vault unchanged, when `stillCurrent` turns false. */
    async saveVaultPayload(
      dek: CryptoKey,
      vault: PersistedVault,
      payload: VaultPayload,
      stillCurrent: () => boolean = () => true,
    ): Promise<PersistedVault | undefined> {
      const encrypted = await encryptAesGcm(dek, encodeUtf8(JSON.stringify(payload)));
      if (!stillCurrent()) {
        return undefined;
      }
      const next: PersistedVault = {
        ...vault,
        payload: blobToStored(encrypted),
      };
      await storage.write(next);
      if (!stillCurrent()) {
        await storage.write(vault);
        return undefined;
      }
      return next;
    },

    async updateVaultSettings(
      partial: Partial<VaultSettings>,
      stillCurrent: () => boolean = () => true,
    ): Promise<PersistedVault | undefined> {
      const vault = await storage.read();
      if (!vault || !stillCurrent()) {
        return undefined;
      }
      const next: PersistedVault = {
        ...vault,
        settings: {
          ...vault.settings,
          ...partial,
        },
      };
      await storage.write(next);
      return next;
    },
  };
}

export type VaultService = ReturnType<typeof createVaultService>;
