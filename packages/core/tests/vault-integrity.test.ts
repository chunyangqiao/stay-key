import { describe, expect, it } from "vitest";

import { validateVaultIntegrity, vaultFingerprint } from "../src";
import { legacyVaultV1 } from "./v1-vault.fixture";

describe("validateVaultIntegrity", () => {
  it("accepts a complete encrypted v1 vault", () => {
    expect(validateVaultIntegrity(legacyVaultV1)).toEqual([]);
  });

  it("rejects cipher material that is not strict base64", () => {
    const vault = structuredClone(legacyVaultV1);
    vault.payload.ciphertext = "not base64!";

    expect(validateVaultIntegrity(vault)).toEqual([
      { path: "payload.ciphertext", kind: "invalid-base64" },
    ]);
  });

  it("rejects salts and initialization vectors with the wrong length", () => {
    const vault = structuredClone(legacyVaultV1);
    vault.masterSalt = "AAAA";
    vault.wrappedDekByRecovery.iv = "AAAA";

    expect(validateVaultIntegrity(vault)).toEqual([
      { path: "masterSalt", kind: "invalid-length" },
      { path: "wrappedDekByRecovery.iv", kind: "invalid-length" },
    ]);
  });

  it("rejects wrapped keys and payloads that cannot authenticate a full AES-GCM record", () => {
    const vault = structuredClone(legacyVaultV1);
    vault.wrappedDekByMaster.ciphertext = "AAAAAAAAAAAAAAAAAAAAAA==";
    vault.payload.ciphertext = "AAAAAAAAAAA=";

    expect(validateVaultIntegrity(vault)).toEqual([
      { path: "wrappedDekByMaster.ciphertext", kind: "invalid-length" },
      { path: "payload.ciphertext", kind: "invalid-length" },
    ]);
  });

  it("rejects invalid failure counters and security settings", () => {
    const vault = structuredClone(legacyVaultV1);
    vault.masterFailCount = -1;
    vault.settings.idleLockMs = 0;

    expect(validateVaultIntegrity(vault)).toEqual([
      { path: "masterFailCount", kind: "invalid-value" },
      { path: "settings.idleLockMs", kind: "invalid-value" },
    ]);
  });

  it("rejects negative and fractional cooldown timestamps", () => {
    const vault = structuredClone(legacyVaultV1);
    vault.masterCooldownUntil = -1;
    vault.recoveryCooldownUntil = 1.5;

    expect(validateVaultIntegrity(vault)).toEqual([
      { path: "masterCooldownUntil", kind: "invalid-value" },
      { path: "recoveryCooldownUntil", kind: "invalid-value" },
    ]);
  });
});

describe("vaultFingerprint", () => {
  it("is compact, deterministic, and changes with vault contents", () => {
    const fingerprint = vaultFingerprint(legacyVaultV1);
    expect(fingerprint).toMatch(/^[0-9a-f]{16}$/);
    expect(vaultFingerprint(legacyVaultV1)).toBe(fingerprint);
    expect(vaultFingerprint({ ...legacyVaultV1, recoveryQuestion: "Different question" })).not.toBe(
      fingerprint,
    );
  });
});
