import { IV_BYTE_LENGTH, SALT_BYTE_LENGTH } from "./constants";

import type { CipherBlob, PersistedVault } from "./vault-types";

const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const WRAPPED_DEK_BYTES = 32 + 16;
const GCM_TAG_BYTES = 16;

export type VaultIntegrityIssue = {
  path: string;
  kind: "invalid-base64" | "invalid-length" | "invalid-value";
};

export function vaultFingerprint(vault: PersistedVault): string {
  const canonical = JSON.stringify(vault, (_key, value: unknown) =>
    typeof value === "object" && value !== null && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value).sort(([left], [right]) => left.localeCompare(right)),
        )
      : value,
  );
  let hash = 0xcbf29ce484222325n;
  for (let index = 0; index < canonical.length; index += 1) {
    hash ^= BigInt(canonical.charCodeAt(index));
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return hash.toString(16).padStart(16, "0");
}

export function validateVaultIntegrity(vault: PersistedVault): VaultIntegrityIssue[] {
  return [
    ...checkLength("masterSalt", vault.masterSalt, SALT_BYTE_LENGTH),
    ...checkLength("recoverySalt", vault.recoverySalt, SALT_BYTE_LENGTH),
    ...checkCipherBlob("wrappedDekByMaster", vault.wrappedDekByMaster, {
      exactBytes: WRAPPED_DEK_BYTES,
    }),
    ...checkCipherBlob("wrappedDekByRecovery", vault.wrappedDekByRecovery, {
      exactBytes: WRAPPED_DEK_BYTES,
    }),
    ...checkCipherBlob("payload", vault.payload, { minBytes: GCM_TAG_BYTES }),
    ...checkInteger("masterFailCount", vault.masterFailCount, 0),
    ...checkOptionalInteger("masterCooldownUntil", vault.masterCooldownUntil, 0),
    ...checkInteger("recoveryFailCount", vault.recoveryFailCount, 0),
    ...checkOptionalInteger("recoveryCooldownUntil", vault.recoveryCooldownUntil, 0),
    ...checkInteger("settings.idleLockMs", vault.settings.idleLockMs, 1),
    ...checkInteger("settings.clipboardClearMs", vault.settings.clipboardClearMs, 1),
  ];
}

function checkInteger(path: string, value: number, minimum: number): VaultIntegrityIssue[] {
  return Number.isSafeInteger(value) && value >= minimum ? [] : [{ path, kind: "invalid-value" }];
}

function checkOptionalInteger(
  path: string,
  value: number | undefined,
  minimum: number,
): VaultIntegrityIssue[] {
  return value === undefined ? [] : checkInteger(path, value, minimum);
}

function checkCipherBlob(
  path: string,
  blob: CipherBlob,
  limits: { exactBytes?: number; minBytes?: number },
): VaultIntegrityIssue[] {
  return [
    ...checkLength(`${path}.iv`, blob.iv, IV_BYTE_LENGTH),
    ...checkLength(`${path}.ciphertext`, blob.ciphertext, limits),
  ];
}

function checkLength(
  path: string,
  value: string,
  limits: number | { exactBytes?: number; minBytes?: number },
): VaultIntegrityIssue[] {
  if (!BASE64_PATTERN.test(value)) {
    return [{ path, kind: "invalid-base64" }];
  }
  const { exactBytes, minBytes } = typeof limits === "number" ? { exactBytes: limits } : limits;
  const bytes = (value.length * 3) / 4 - (value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0);
  if (exactBytes !== undefined && bytes !== exactBytes) {
    return [{ path, kind: "invalid-length" }];
  }
  if (minBytes !== undefined && bytes < minBytes) {
    return [{ path, kind: "invalid-length" }];
  }
  return [];
}
