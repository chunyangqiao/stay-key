import { describe, expect, it } from "vitest";

import { parseSyncEnvelope } from "../src";

import type { SyncEnvelope } from "../src";
import type { PersistedVault } from "@stay-key/core";

const vault: PersistedVault = {
  version: 1,
  masterSalt: "master-salt",
  recoverySalt: "recovery-salt",
  recoveryQuestion: "第一只宠物的名字",
  wrappedDekByMaster: { iv: "master-iv", ciphertext: "master-ciphertext" },
  wrappedDekByRecovery: { iv: "recovery-iv", ciphertext: "recovery-ciphertext" },
  payload: { iv: "payload-iv", ciphertext: "payload-ciphertext" },
  masterFailCount: 0,
  recoveryFailCount: 0,
  settings: { idleLockMs: 120_000, clipboardClearMs: 30_000 },
};

const envelope: SyncEnvelope = {
  protocolVersion: 3,
  syncRevision: 3,
  authRevision: 1,
  vault,
};

describe("parseSyncEnvelope", () => {
  it("accepts a complete encrypted envelope", () => {
    expect(parseSyncEnvelope(envelope)).toEqual({ ok: true, envelope });
  });

  it("accepts revision zero for a vault that has never been written", () => {
    const initial = { ...envelope, syncRevision: 0, authRevision: 0 };
    expect(parseSyncEnvelope(initial)).toEqual({ ok: true, envelope: initial });
  });

  it("reports a missing required field as an invalid envelope", () => {
    const { protocolVersion: _ignored, ...withoutVersion } = envelope;
    expect(parseSyncEnvelope(withoutVersion)).toEqual({
      ok: false,
      error: {
        code: "invalid-envelope",
        issues: [{ path: "protocolVersion", kind: "missing" }],
      },
    });
  });

  it("requires both the sync revision and the auth revision", () => {
    const { syncRevision: _syncRevision, ...withoutSyncRevision } = envelope;
    expect(parseSyncEnvelope(withoutSyncRevision)).toEqual({
      ok: false,
      error: {
        code: "invalid-envelope",
        issues: [{ path: "syncRevision", kind: "missing" }],
      },
    });

    const { authRevision: _authRevision, ...withoutAuthRevision } = envelope;
    expect(parseSyncEnvelope(withoutAuthRevision)).toEqual({
      ok: false,
      error: {
        code: "invalid-envelope",
        issues: [{ path: "authRevision", kind: "missing" }],
      },
    });
  });

  it("rejects an unknown required protocol version as incompatible", () => {
    expect(parseSyncEnvelope({ ...envelope, protocolVersion: 4 })).toEqual({
      ok: false,
      error: {
        code: "protocol-incompatible",
        supportedProtocolVersion: 3,
        receivedProtocolVersion: 4,
      },
    });
  });

  it("rejects a malformed protocol version", () => {
    expect(parseSyncEnvelope({ ...envelope, protocolVersion: "1" })).toEqual({
      ok: false,
      error: {
        code: "invalid-envelope",
        issues: [{ path: "protocolVersion", kind: "malformed" }],
      },
    });
  });

  it("rejects protocol versions below one as malformed", () => {
    expect(parseSyncEnvelope({ ...envelope, protocolVersion: 0 })).toEqual({
      ok: false,
      error: {
        code: "invalid-envelope",
        issues: [{ path: "protocolVersion", kind: "malformed" }],
      },
    });
  });

  it("rejects malformed revisions", () => {
    expect(parseSyncEnvelope({ ...envelope, syncRevision: -1 })).toEqual({
      ok: false,
      error: {
        code: "invalid-envelope",
        issues: [{ path: "syncRevision", kind: "malformed" }],
      },
    });
    expect(parseSyncEnvelope({ ...envelope, authRevision: 1.5 })).toEqual({
      ok: false,
      error: {
        code: "invalid-envelope",
        issues: [{ path: "authRevision", kind: "malformed" }],
      },
    });
  });

  it("reports missing nested vault fields", () => {
    const { payload: _ignored, ...vaultWithoutPayload } = vault;
    expect(parseSyncEnvelope({ ...envelope, vault: vaultWithoutPayload })).toEqual({
      ok: false,
      error: {
        code: "invalid-envelope",
        issues: [{ path: "vault.payload", kind: "missing" }],
      },
    });
  });

  it("rejects an unsupported vault format version as incompatible", () => {
    expect(parseSyncEnvelope({ ...envelope, vault: { ...vault, version: 2 } })).toEqual({
      ok: false,
      error: {
        code: "vault-version-incompatible",
        supportedVaultVersion: 1,
        receivedVaultVersion: 2,
      },
    });
  });

  it("rejects a malformed vault format version", () => {
    expect(parseSyncEnvelope({ ...envelope, vault: { ...vault, version: "1" } })).toEqual({
      ok: false,
      error: {
        code: "invalid-envelope",
        issues: [{ path: "vault.version", kind: "malformed" }],
      },
    });
  });

  it("rejects unknown fields inside the vault", () => {
    expect(parseSyncEnvelope({ ...envelope, vault: { ...vault, pendingMerge: true } })).toEqual({
      ok: false,
      error: {
        code: "invalid-envelope",
        issues: [{ path: "vault.pendingMerge", kind: "unknown-field" }],
      },
    });

    expect(
      parseSyncEnvelope({
        ...envelope,
        vault: { ...vault, settings: { ...vault.settings, theme: "dark" } },
      }),
    ).toEqual({
      ok: false,
      error: {
        code: "invalid-envelope",
        issues: [{ path: "vault.settings.theme", kind: "unknown-field" }],
      },
    });

    expect(
      parseSyncEnvelope({
        ...envelope,
        vault: { ...vault, payload: { ...vault.payload, extra: "ciphertext" } },
      }),
    ).toEqual({
      ok: false,
      error: {
        code: "invalid-envelope",
        issues: [{ path: "vault.payload.extra", kind: "unknown-field" }],
      },
    });
  });

  it("rejects unknown envelope fields instead of guessing their meaning", () => {
    expect(parseSyncEnvelope({ ...envelope, pendingMerge: true })).toEqual({
      ok: false,
      error: {
        code: "invalid-envelope",
        issues: [{ path: "pendingMerge", kind: "unknown-field" }],
      },
    });
  });

  it("rejects a payload that is not an object", () => {
    expect(parseSyncEnvelope(undefined)).toEqual({
      ok: false,
      error: {
        code: "invalid-envelope",
        issues: [{ path: "", kind: "malformed" }],
      },
    });
  });
});
