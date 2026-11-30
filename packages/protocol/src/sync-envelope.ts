import { persistedVaultSchema } from "@stay-key/core";
import { z } from "zod";

import { authRevisionSchema, syncRevisionSchema } from "./sync-revision";

import type { PersistedVault } from "@stay-key/core";
import type {
  InvalidEnvelopeError,
  ProtocolIncompatibleError,
  SyncEnvelopeIssue,
} from "./sync-error";

export const SYNC_PROTOCOL_VERSION = 1;

export const syncEnvelopeSchema = z
  .object({
    protocolVersion: z.literal(SYNC_PROTOCOL_VERSION),
    syncRevision: syncRevisionSchema,
    authRevision: authRevisionSchema,
    vault: persistedVaultSchema,
  })
  .strict();

/** The snapshot a client reads or submits; `syncRevision` is its compare-and-swap base. */
export type SyncEnvelope = {
  protocolVersion: typeof SYNC_PROTOCOL_VERSION;
  syncRevision: number;
  authRevision: number;
  vault: PersistedVault;
};

export type SyncEnvelopeParseError = InvalidEnvelopeError | ProtocolIncompatibleError;

export type SyncEnvelopeParseResult =
  | { ok: true; envelope: SyncEnvelope }
  | { ok: false; error: SyncEnvelopeParseError };

export function parseSyncEnvelope(value: unknown): SyncEnvelopeParseResult {
  if (!isRecord(value)) {
    return invalidEnvelope([{ path: "", kind: "malformed" }]);
  }

  const protocolVersion = value.protocolVersion;
  if (protocolVersion === undefined) {
    return invalidEnvelope([{ path: "protocolVersion", kind: "missing" }]);
  }

  if (typeof protocolVersion !== "number" || !Number.isSafeInteger(protocolVersion)) {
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

  const result = syncEnvelopeSchema.safeParse(value);
  if (!result.success) {
    return invalidEnvelope(toIssues(value, result.error.issues));
  }

  return { ok: true, envelope: result.data };
}

type SchemaIssue = z.core.$ZodIssue;

function invalidEnvelope(issues: SyncEnvelopeIssue[]): SyncEnvelopeParseResult {
  return { ok: false, error: { code: "invalid-envelope", issues } };
}

function toIssues(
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
