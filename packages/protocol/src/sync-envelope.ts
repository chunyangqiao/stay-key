import {
  cipherBlobSchema,
  PERSISTED_VAULT_VERSION,
  persistedVaultSchema,
  vaultSettingsSchema,
} from "@stay-key/core";
import { z } from "zod";

import { SYNC_PROTOCOL_VERSION } from "./constants.mjs";
import { authRevisionSchema, syncRevisionSchema } from "./sync-revision";

import type {
  InvalidEnvelopeError,
  ProtocolIncompatibleError,
  SyncEnvelopeIssue,
  VaultVersionIncompatibleError,
} from "./sync-error";
import type { PersistedVault } from "@stay-key/core";

export { SYNC_PROTOCOL_VERSION } from "./constants.mjs";

const syncVaultSchema = persistedVaultSchema
  .extend({
    wrappedDekByMaster: cipherBlobSchema.strict(),
    wrappedDekByRecovery: cipherBlobSchema.strict(),
    payload: cipherBlobSchema.strict(),
    settings: vaultSettingsSchema.strict(),
  })
  .strict();

export const syncEnvelopeSchema = z
  .object({
    protocolVersion: z.literal(SYNC_PROTOCOL_VERSION),
    syncRevision: syncRevisionSchema,
    authRevision: authRevisionSchema,
    vault: syncVaultSchema,
  })
  .strict();

/** The snapshot a client reads or submits; `syncRevision` is its compare-and-swap base. */
export type SyncEnvelope = {
  protocolVersion: typeof SYNC_PROTOCOL_VERSION;
  syncRevision: number;
  authRevision: number;
  vault: PersistedVault;
};

export type SyncEnvelopeParseError =
  | InvalidEnvelopeError
  | ProtocolIncompatibleError
  | VaultVersionIncompatibleError;

type SyncEnvelopeParseResult =
  | { ok: true; envelope: SyncEnvelope }
  | { ok: false; error: SyncEnvelopeParseError };

type SyncVaultParseResult =
  | { ok: true; vault: PersistedVault }
  | { ok: false; error: SyncEnvelopeParseError };

type SyncProtocolVersionParseResult =
  | { ok: true; protocolVersion: typeof SYNC_PROTOCOL_VERSION; value: Record<string, unknown> }
  | { ok: false; error: SyncEnvelopeParseError };

export function parseSyncProtocolVersion(value: unknown): SyncProtocolVersionParseResult {
  if (!isRecord(value)) {
    return invalidEnvelope([{ path: "", kind: "malformed" }]);
  }

  const protocolVersion = value.protocolVersion;
  if (protocolVersion === undefined) {
    return invalidEnvelope([{ path: "protocolVersion", kind: "missing" }]);
  }

  if (
    typeof protocolVersion !== "number" ||
    !Number.isSafeInteger(protocolVersion) ||
    protocolVersion < 1
  ) {
    return invalidEnvelope([{ path: "protocolVersion", kind: "malformed" }]);
  }

  if (protocolVersion !== SYNC_PROTOCOL_VERSION) {
    return {
      ok: false,
      error: {
        code: "protocol-incompatible",
        supportedProtocolVersion: SYNC_PROTOCOL_VERSION,
        receivedProtocolVersion: protocolVersion,
      },
    };
  }

  return { ok: true, protocolVersion: SYNC_PROTOCOL_VERSION, value };
}

export function parseSyncVault(value: unknown): SyncVaultParseResult {
  const version = parseVaultVersion(value);
  if (!version.ok) {
    return version;
  }

  const result = syncVaultSchema.safeParse(value);
  if (!result.success) {
    return invalidEnvelope(
      isRecord(value)
        ? toEnvelopeIssues(value, result.error.issues)
        : [{ path: "", kind: "malformed" }],
    );
  }

  return { ok: true, vault: result.data };
}

export function parseSyncEnvelope(value: unknown): SyncEnvelopeParseResult {
  const version = parseSyncProtocolVersion(value);
  if (!version.ok) {
    return version;
  }

  const vault = parseVaultVersion(version.value.vault);
  if (!vault.ok) {
    return vault;
  }

  const result = syncEnvelopeSchema.safeParse(value);
  if (!result.success) {
    return invalidEnvelope(toEnvelopeIssues(version.value, result.error.issues));
  }

  return { ok: true, envelope: result.data };
}

type VaultVersionParseResult = { ok: true } | { ok: false; error: VaultVersionIncompatibleError };

function parseVaultVersion(value: unknown): VaultVersionParseResult {
  const vaultVersion = readVaultVersion(value);
  if (vaultVersion !== undefined && vaultVersion !== PERSISTED_VAULT_VERSION) {
    return {
      ok: false,
      error: {
        code: "vault-version-incompatible",
        supportedVaultVersion: PERSISTED_VAULT_VERSION,
        receivedVaultVersion: vaultVersion,
      },
    };
  }
  return { ok: true };
}

type SchemaIssue = z.core.$ZodIssue;

function invalidEnvelope(issues: SyncEnvelopeIssue[]): { ok: false; error: InvalidEnvelopeError } {
  return { ok: false, error: { code: "invalid-envelope", issues } };
}

export function toEnvelopeIssues(
  input: Record<string, unknown>,
  issues: readonly SchemaIssue[],
): SyncEnvelopeIssue[] {
  return issues.flatMap<SyncEnvelopeIssue>((issue) => {
    if (issue.code === "unrecognized_keys") {
      return (issue.keys ?? []).map((key) => ({
        path: [...issue.path, key].map(String).join("."),
        kind: "unknown-field" as const,
      }));
    }

    return [
      {
        path: issue.path.map(String).join("."),
        kind:
          issue.code === "invalid_type" && readPath(input, issue.path) === undefined
            ? ("missing" as const)
            : ("malformed" as const),
      },
    ];
  });
}

function readPath(value: unknown, path: PropertyKey[]): unknown {
  let current = value;
  for (const segment of path) {
    if (typeof current !== "object" || current === null) {
      return undefined;
    }
    current = (current as Record<PropertyKey, unknown>)[segment];
  }
  return current;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readVaultVersion(value: unknown): number | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const version = value.version;
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) {
    return undefined;
  }
  return version;
}
