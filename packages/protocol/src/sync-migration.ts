import { vaultFingerprint } from "@stay-key/core";
import { z } from "zod";

import {
  SYNC_PROTOCOL_VERSION,
  parseSyncProtocolVersion,
  parseSyncVault,
  toEnvelopeIssues,
} from "./sync-envelope";
import { authRevisionSchema, syncRevisionSchema } from "./sync-revision";

import type { SyncEnvelopeParseError } from "./sync-envelope";
import type {
  InvalidEnvelopeError,
  SyncEnvelopeIssue,
  VaultIntegrityInvalidError,
} from "./sync-error";
import type { PersistedVault } from "@stay-key/core";

const migrationIdSchema = z.string().min(1).max(128);

export const MIGRATION_SOURCES = ["extension", "desktop"] as const;

export type MigrationSource = (typeof MIGRATION_SOURCES)[number];

const migrationSourceSchema = z.enum(MIGRATION_SOURCES);

const migrationRequestSchema = z
  .object({
    protocolVersion: z.literal(SYNC_PROTOCOL_VERSION),
    fingerprint: z.string().min(1),
    vault: z.unknown(),
  })
  .strict();

export type SyncMigrationRequest = {
  protocolVersion: typeof SYNC_PROTOCOL_VERSION;
  fingerprint: string;
  vault: PersistedVault;
};

type SyncMigrationRequestParseResult =
  | { ok: true; request: SyncMigrationRequest }
  | { ok: false; error: SyncEnvelopeParseError };

/** A complete encrypted `PersistedVault` v1; migration never uses the plaintext entry file. */
export function parseSyncMigrationRequest(value: unknown): SyncMigrationRequestParseResult {
  const version = parseSyncProtocolVersion(value);
  if (!version.ok) {
    return version;
  }

  const wrapper = migrationRequestSchema.safeParse(version.value);
  const vault = parseSyncVault(version.value.vault);
  if (!vault.ok && !isInvalidEnvelope(vault.error)) {
    return vault;
  }

  if (!wrapper.success || !vault.ok) {
    return {
      ok: false,
      error: {
        code: "invalid-envelope",
        issues: uniqueIssues([
          ...(wrapper.success ? [] : toEnvelopeIssues(version.value, wrapper.error.issues)),
          ...(vault.ok || !isInvalidEnvelope(vault.error)
            ? []
            : vault.error.issues.map((issue) => ({
                ...issue,
                path: issue.path === "" ? "vault" : `vault.${issue.path}`,
              }))),
        ]),
      },
    };
  }

  if (version.value.fingerprint !== vaultFingerprint(vault.vault)) {
    return {
      ok: false,
      error: {
        code: "invalid-envelope",
        issues: [{ path: "fingerprint", kind: "malformed" }],
      },
    };
  }

  return {
    ok: true,
    request: {
      protocolVersion: SYNC_PROTOCOL_VERSION,
      fingerprint: version.value.fingerprint,
      vault: vault.vault,
    },
  };
}

function uniqueIssues(issues: SyncEnvelopeIssue[]): SyncEnvelopeIssue[] {
  const seen = new Set<string>();
  return issues.filter((issue) => {
    if (seen.has(issue.path)) {
      return false;
    }
    seen.add(issue.path);
    return true;
  });
}

function isInvalidEnvelope(error: SyncEnvelopeParseError): error is InvalidEnvelopeError {
  return error.code === "invalid-envelope";
}

export const syncMigrationSubmissionSchema = z
  .object({ migrationId: migrationIdSchema, status: z.literal("pending") })
  .strict();

export type SyncMigrationSubmission = z.infer<typeof syncMigrationSubmissionSchema>;

export type SyncMigrationStatus =
  | { status: "pending" }
  | {
      status: "committed";
      source: MigrationSource;
      syncRevision: number;
      authRevision: number;
    }
  | { status: "cancelled" };

const syncMigrationStatusResponseSchema = z.discriminatedUnion("status", [
  z.object({ migrationId: migrationIdSchema, status: z.literal("pending") }).strict(),
  z
    .object({
      migrationId: migrationIdSchema,
      status: z.literal("committed"),
      source: migrationSourceSchema,
      syncRevision: syncRevisionSchema,
      authRevision: authRevisionSchema,
    })
    .strict(),
  z.object({ migrationId: migrationIdSchema, status: z.literal("cancelled") }).strict(),
]);

type SyncMigrationStatusResponse = z.infer<typeof syncMigrationStatusResponseSchema>;

export function parseSyncMigrationStatusResponse(
  value: unknown,
): SyncMigrationStatusResponse | undefined {
  const result = syncMigrationStatusResponseSchema.safeParse(value);
  return result.success ? result.data : undefined;
}

type MigrationBusyError = { code: "migration-busy" };
export type MigrationNotFoundError = { code: "migration-not-found" };
export type MigrationDecisionInvalidError = { code: "migration-decision-invalid" };

export type MigrationStageError =
  | SyncEnvelopeParseError
  | VaultIntegrityInvalidError
  | MigrationBusyError;
