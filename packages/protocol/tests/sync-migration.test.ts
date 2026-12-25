import { describe, expect, it } from "vitest";

import { parseSyncMigrationRequest, parseSyncMigrationStatusResponse } from "../src";

import type { PersistedVault } from "@stay-key/core";

const VAULT_FINGERPRINT = "de784ead6be039b9";

const vault: PersistedVault = {
  version: 1,
  masterSalt: "CkHRjvWwJzPM332ibt6JjQ==",
  recoverySalt: "UdzQoy0CT/F/mPBJb0U54A==",
  recoveryQuestion: "第一只宠物的名字",
  wrappedDekByMaster: {
    iv: "WzzggtxJ5wVZ+5cx",
    ciphertext: "ekIEb7+Y/g2j0qbHsvCFU92RBFN6oyLuWPsD65kHjKNKvx1aMPeWQ+Rh+R/ATFG5",
  },
  wrappedDekByRecovery: {
    iv: "jqjJFBM1VM+Q5F4X",
    ciphertext: "UTKqHvMcNE71A1k64IVcYUaFJiQrGgAKL+EjlK9Pu+IazQLT4kKKFW8Ul4tYepup",
  },
  payload: {
    iv: "yY9coqqktfgfpAYX",
    ciphertext:
      "SregadPpePiydyXwlbZTiUs2Wkf1koAefdPuK2oCAzKba9Agu8QEd4ZGSaCE7GcLAPIqEHcoAJ2AuyitaOmrZ/61yhG0MnXv3jDZuRtEb+z8bMUmwn/gSROqM2fJyMnw4oXkJhfrKuEUhE7Hwxddo2MjxPT+QoQ/y6mcn6Y8U8+MTMEEbvVwiLRKx6t2M06jmQW+RJv/ukxOIVKLesYEKQjKAKRMQR7VBHMt",
  },
  masterFailCount: 0,
  recoveryFailCount: 0,
  settings: {
    idleLockMs: 120000,
    clipboardClearMs: 30000,
    listMaskEnabled: true,
    currentSiteSegmentEnabled: true,
  },
};

describe("sync migration protocol", () => {
  it("accepts the complete encrypted v1 vault and nothing else", () => {
    const parsed = parseSyncMigrationRequest({
      protocolVersion: 3,
      fingerprint: VAULT_FINGERPRINT,
      vault,
    });

    expect(parsed).toEqual({
      ok: true,
      request: {
        protocolVersion: 3,
        fingerprint: VAULT_FINGERPRINT,
        vault,
      },
    });
  });

  it("rejects a vault whose bytes changed during transfer", () => {
    expect(
      parseSyncMigrationRequest({
        protocolVersion: 3,
        fingerprint: VAULT_FINGERPRINT,
        vault: { ...vault, recoveryQuestion: "Changed in transit" },
      }),
    ).toEqual({
      ok: false,
      error: {
        code: "invalid-envelope",
        issues: [{ path: "fingerprint", kind: "malformed" }],
      },
    });
  });

  it("rejects plaintext entry fields, unknown envelope fields, and missing versions", () => {
    const withEntries = parseSyncMigrationRequest({
      protocolVersion: 3,
      fingerprint: VAULT_FINGERPRINT,
      entries: [{ host: "example.com", password: "hunter2" }],
      vault: { ...vault, entries: [{ password: "hunter2" }] },
    });
    expect(withEntries.ok).toBe(false);
    if (!withEntries.ok) {
      expect(withEntries.error).toEqual({
        code: "invalid-envelope",
        issues: [
          { path: "entries", kind: "unknown-field" },
          { path: "vault.entries", kind: "unknown-field" },
        ],
      });
    }

    expect(parseSyncMigrationRequest({ fingerprint: VAULT_FINGERPRINT, vault })).toMatchObject({
      ok: false,
      error: { code: "invalid-envelope", issues: [{ path: "protocolVersion", kind: "missing" }] },
    });
    expect(parseSyncMigrationRequest({ protocolVersion: 3, fingerprint: "abc" })).toMatchObject({
      ok: false,
      error: { code: "invalid-envelope", issues: [{ path: "vault", kind: "missing" }] },
    });
  });

  it("reports incompatible protocol and vault versions separately", () => {
    expect(
      parseSyncMigrationRequest({
        protocolVersion: 4,
        fingerprint: VAULT_FINGERPRINT,
        vault,
      }),
    ).toEqual({
      ok: false,
      error: {
        code: "protocol-incompatible",
        supportedProtocolVersion: 3,
        receivedProtocolVersion: 4,
      },
    });
    expect(
      parseSyncMigrationRequest({
        protocolVersion: 3,
        fingerprint: VAULT_FINGERPRINT,
        vault: { ...vault, version: 2 },
      }),
    ).toEqual({
      ok: false,
      error: {
        code: "vault-version-incompatible",
        supportedVaultVersion: 1,
        receivedVaultVersion: 2,
      },
    });
  });

  it("parses pending, committed, and cancelled migration status responses", () => {
    expect(parseSyncMigrationStatusResponse({ migrationId: "m-1", status: "pending" })).toEqual({
      migrationId: "m-1",
      status: "pending",
    });
    expect(
      parseSyncMigrationStatusResponse({
        migrationId: "m-1",
        status: "committed",
        source: "extension",
        syncRevision: 3,
        authRevision: 1,
      }),
    ).toEqual({
      migrationId: "m-1",
      status: "committed",
      source: "extension",
      syncRevision: 3,
      authRevision: 1,
    });
    expect(parseSyncMigrationStatusResponse({ migrationId: "m-1", status: "cancelled" })).toEqual({
      migrationId: "m-1",
      status: "cancelled",
    });
  });

  it("rejects malformed or unknown migration statuses", () => {
    expect(parseSyncMigrationStatusResponse({ status: "pending" })).toBeUndefined();
    expect(
      parseSyncMigrationStatusResponse({ migrationId: "m-1", status: "merged" }),
    ).toBeUndefined();
    expect(
      parseSyncMigrationStatusResponse({
        migrationId: "m-1",
        status: "committed",
        source: "extension",
        syncRevision: 1,
        authRevision: 0,
        extra: true,
      }),
    ).toBeUndefined();
  });
});
