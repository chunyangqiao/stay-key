import { IV_BYTE_LENGTH, SALT_BYTE_LENGTH } from "./constants";

import type { CipherBlob, PersistedVault } from "./vault-types";

const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const WRAPPED_DEK_BYTES = 32 + 16;
const GCM_TAG_BYTES = 16;

export type VaultIntegrityIssue = {
  path: string;
  kind: "invalid-base64" | "invalid-length";
};

/**
 * Checks the encrypted v1 structure without a PIN, DEK, or plaintext: every blob must be strict
 * base64 with the shape AES-GCM needs, so a truncated or corrupted migration never becomes
 * authoritative.
 */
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
  ];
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
