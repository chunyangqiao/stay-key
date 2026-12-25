import { z } from "zod";

import { syncRevisionSchema } from "./sync-revision";

import type { VaultIntegrityIssue } from "@stay-key/core";

export type SyncEnvelopeIssue = {
  path: string;
  kind: "missing" | "malformed" | "unknown-field";
};

export type InvalidEnvelopeError = {
  code: "invalid-envelope";
  issues: SyncEnvelopeIssue[];
};

export type ProtocolIncompatibleError = {
  code: "protocol-incompatible";
  supportedProtocolVersion: number;
  receivedProtocolVersion: number;
};

export type VaultVersionIncompatibleError = {
  code: "vault-version-incompatible";
  supportedVaultVersion: number;
  receivedVaultVersion: number;
};

export type SyncConflict = {
  expectedSyncRevision: number;
  currentSyncRevision: number;
};

export type SyncConflictError = SyncConflict & {
  code: "sync-conflict";
};

export type NotPairedError = {
  code: "not-paired";
};

type CredentialRevokedError = {
  code: "credential-revoked";
};

type PairingCodeInvalidError = {
  code: "pairing-code-invalid";
};

type PairingCodeExpiredError = {
  code: "pairing-code-expired";
};

type PairingCodeUsedError = {
  code: "pairing-code-used";
};

type PairingRequestInvalidError = {
  code: "pairing-request-invalid";
};

export type PairingUnavailableError = {
  code: "pairing-unavailable";
};

type ServiceUnavailableError = {
  code: "service-unavailable";
};

export type VaultIntegrityInvalidError = {
  code: "vault-integrity-invalid";
  issues: VaultIntegrityIssue[];
};

export type PairingError =
  | PairingCodeInvalidError
  | PairingCodeExpiredError
  | PairingCodeUsedError
  | PairingRequestInvalidError
  | PairingUnavailableError;

export type SyncError =
  | InvalidEnvelopeError
  | ProtocolIncompatibleError
  | VaultVersionIncompatibleError
  | SyncConflictError
  | NotPairedError
  | CredentialRevokedError
  | ServiceUnavailableError
  | VaultIntegrityInvalidError;

const envelopeIssueSchema = z
  .object({
    path: z.string(),
    kind: z.enum(["missing", "malformed", "unknown-field"]),
  })
  .strict();

const vaultIntegrityIssueSchema = z
  .object({
    path: z.string(),
    kind: z.enum(["invalid-base64", "invalid-length", "invalid-value"]),
  })
  .strict();

export const syncConflictSchema = z
  .object({
    expectedSyncRevision: syncRevisionSchema,
    currentSyncRevision: syncRevisionSchema,
  })
  .strict();

const syncErrorSchema = z.discriminatedUnion("code", [
  z
    .object({
      code: z.literal("invalid-envelope"),
      issues: z.array(envelopeIssueSchema),
    })
    .strict(),
  z
    .object({
      code: z.literal("protocol-incompatible"),
      supportedProtocolVersion: z.number().int(),
      receivedProtocolVersion: z.number().int(),
    })
    .strict(),
  z
    .object({
      code: z.literal("vault-version-incompatible"),
      supportedVaultVersion: z.number().int(),
      receivedVaultVersion: z.number().int(),
    })
    .strict(),
  syncConflictSchema.extend({ code: z.literal("sync-conflict") }),
  z.object({ code: z.literal("not-paired") }).strict(),
  z.object({ code: z.literal("credential-revoked") }).strict(),
  z.object({ code: z.literal("service-unavailable") }).strict(),
  z
    .object({
      code: z.literal("vault-integrity-invalid"),
      issues: z.array(vaultIntegrityIssueSchema),
    })
    .strict(),
]);

const pairingErrorSchema = z.discriminatedUnion("code", [
  z.object({ code: z.literal("pairing-code-invalid") }).strict(),
  z.object({ code: z.literal("pairing-code-expired") }).strict(),
  z.object({ code: z.literal("pairing-code-used") }).strict(),
  z.object({ code: z.literal("pairing-request-invalid") }).strict(),
  z.object({ code: z.literal("pairing-unavailable") }).strict(),
]);

export function parseSyncError(value: unknown): SyncError | undefined {
  const result = syncErrorSchema.safeParse(value);
  return result.success ? result.data : undefined;
}

export function parsePairingError(value: unknown): PairingError | undefined {
  const result = pairingErrorSchema.safeParse(value);
  return result.success ? result.data : undefined;
}
