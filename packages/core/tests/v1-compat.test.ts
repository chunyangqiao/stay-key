import { describe, expect, it } from "vitest";

import { createVaultService } from "../src";
import { legacyVaultV1 } from "./v1-vault.fixture";

import type { PersistedVault } from "../src";

function storageHolding(initial: PersistedVault) {
  let stored = structuredClone(initial);
  return {
    storage: {
      async read() {
        return structuredClone(stored);
      },
      async write(vault: PersistedVault) {
        stored = structuredClone(vault);
      },
      async clear() {},
    },
    snapshot: () => stored,
  };
}

describe("PersistedVault v1 compatibility", () => {
  it("unlocks an existing v1 vault with its PIN and its recovery answer", async () => {
    const { storage } = storageHolding(legacyVaultV1);
    const service = createVaultService(storage);

    const byPin = await service.unlockWithMasterPassword("246810");
    const byRecovery = await service.unlockWithRecoveryAnswer("legacy-answer-1");

    for (const result of [byPin, byRecovery]) {
      expect(result.ok && result.payload.entries.map((entry) => entry.id)).toEqual(["legacy-1"]);
    }
  });

  it("writes back only v1 fields, without sync revisions", async () => {
    const { storage, snapshot } = storageHolding(legacyVaultV1);
    const service = createVaultService(storage);
    const unlocked = await service.unlockWithMasterPassword("246810");
    if (!unlocked.ok) {
      throw new Error("expected unlock to succeed");
    }

    await service.saveVaultPayload(unlocked.dek, unlocked.vault, { entries: [] });
    await service.updateVaultSettings({ idleLockMs: 60_000 });

    const allowedKeys = new Set([
      "version",
      "masterSalt",
      "recoverySalt",
      "recoveryQuestion",
      "wrappedDekByMaster",
      "wrappedDekByRecovery",
      "payload",
      "masterFailCount",
      "masterCooldownUntil",
      "recoveryFailCount",
      "recoveryCooldownUntil",
      "settings",
    ]);
    const keys = Object.keys(snapshot());
    expect(keys.filter((key) => !allowedKeys.has(key))).toEqual([]);
    expect(snapshot().version).toBe(1);
    expect(snapshot().settings.idleLockMs).toBe(60_000);
  });
});
