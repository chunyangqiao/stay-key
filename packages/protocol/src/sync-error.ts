import { z } from "zod";

import { syncRevisionSchema } from "./sync-revision";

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

export type CredentialRevokedError = {
  code: "credential-revoked";
};

export type PairingCodeInvalidError = {
  code: "pairing-code-invalid";
};

export type PairingCodeExpiredError = {
  code: "pairing-code-expired";
};

export type PairingCodeUsedError = {
  code: "pairing-code-used";
};

export type PairingRequestInvalidError = {
  code: "pairing-request-invalid";
};

export type PairingUnavailableError = {
  code: "pairing-unavailable";
};

export type ServiceUnavailableError = {
  code: "service-unavailable";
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
  | ServiceUnavailableError;

const envelopeIssueSchema = z.object({
  path: z.string(),
  kind: z.enum(["missing", "malformed", "unknown-field"]),
});

export const syncConflictSchema = z.object({
  expectedSyncRevision: syncRevisionSchema,
  currentSyncRevision: syncRevisionSchema,
});

export const syncErrorSchema = z.discriminatedUnion("code", [
  z.object({
    code: z.literal("invalid-envelope"),
    issues: z.array(envelopeIssueSchema),
  }),
  z.object({
    code: z.literal("protocol-incompatible"),
    supportedProtocolVersion: z.number().int(),
    receivedProtocolVersion: z.number().int(),
  }),
  z.object({
    code: z.literal("vault-version-incompatible"),
    supportedVaultVersion: z.number().int(),
    receivedVaultVersion: z.number().int(),
  }),
  syncConflictSchema.extend({ code: z.literal("sync-conflict") }),
  z.object({ code: z.literal("not-paired") }),
  z.object({ code: z.literal("credential-revoked") }),
  z.object({ code: z.literal("service-unavailable") }),
]);

const pairingErrorSchema = z.discriminatedUnion("code", [
  z.object({ code: z.literal("pairing-code-invalid") }),
  z.object({ code: z.literal("pairing-code-expired") }),
  z.object({ code: z.literal("pairing-code-used") }),
  z.object({ code: z.literal("pairing-request-invalid") }),
  z.object({ code: z.literal("pairing-unavailable") }),
]);

export function parseSyncError(value: unknown): SyncError | undefined {
  const result = syncErrorSchema.safeParse(value);
  return result.success ? result.data : undefined;
}

export function parsePairingError(value: unknown): PairingError | undefined {
  const result = pairingErrorSchema.safeParse(value);
  return result.success ? result.data : undefined;
}
