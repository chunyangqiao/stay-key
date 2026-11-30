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

export type SyncConflictError = {
  code: "sync-conflict";
  expectedSyncRevision: number;
  currentSyncRevision: number;
};

export type NotPairedError = {
  code: "not-paired";
};

export type CredentialRevokedError = {
  code: "credential-revoked";
};

export type ServiceUnavailableError = {
  code: "service-unavailable";
};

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
  z.object({
    code: z.literal("sync-conflict"),
    expectedSyncRevision: syncRevisionSchema,
    currentSyncRevision: syncRevisionSchema,
  }),
  z.object({ code: z.literal("not-paired") }),
  z.object({ code: z.literal("credential-revoked") }),
  z.object({ code: z.literal("service-unavailable") }),
]);

export function parseSyncError(value: unknown): SyncError | undefined {
  const result = syncErrorSchema.safeParse(value);
  return result.success ? result.data : undefined;
}
