import { describe, expect, it } from "vitest";

import { parseSyncError } from "../src";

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
});
