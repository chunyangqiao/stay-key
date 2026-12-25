import { describe, expect, it } from "vitest";

import { parsePairingError, parseSyncError } from "../src";

import type { SyncError } from "../src";

describe("parseSyncError", () => {
  const errors: SyncError[] = [
    {
      code: "invalid-envelope",
      issues: [{ path: "vault.payload", kind: "missing" }],
    },
    {
      code: "protocol-incompatible",
      supportedProtocolVersion: 1,
      receivedProtocolVersion: 2,
    },
    {
      code: "vault-version-incompatible",
      supportedVaultVersion: 1,
      receivedVaultVersion: 2,
    },
    {
      code: "sync-conflict",
      expectedSyncRevision: 2,
      currentSyncRevision: 3,
    },
    { code: "not-paired" },
    { code: "credential-revoked" },
    { code: "service-unavailable" },
    {
      code: "vault-integrity-invalid",
      issues: [{ path: "payload.ciphertext", kind: "invalid-base64" }],
    },
  ];

  it.each(errors)("round-trips a $code error payload", (error) => {
    expect(parseSyncError(error)).toEqual(error);
  });

  it("rejects an unknown error code instead of guessing its meaning", () => {
    expect(parseSyncError({ code: "retry-later" })).toBeUndefined();
  });

  it("rejects a malformed sync conflict", () => {
    expect(
      parseSyncError({ code: "sync-conflict", expectedSyncRevision: -1, currentSyncRevision: 3 }),
    ).toBeUndefined();
  });

  it("rejects unknown fields instead of silently discarding protocol semantics", () => {
    expect(parseSyncError({ code: "not-paired", retryAfter: 5 })).toBeUndefined();
    expect(
      parseSyncError({
        code: "invalid-envelope",
        issues: [{ path: "vault", kind: "missing", retry: true }],
      }),
    ).toBeUndefined();
    expect(parsePairingError({ code: "pairing-code-invalid", attempts: 2 })).toBeUndefined();
  });
});
