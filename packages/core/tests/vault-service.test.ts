import { describe, expect, it } from "vitest";

import {
  COOLDOWN_MS,
  createVaultService,
  encryptVaultPayload,
  mergeVaultSettings,
  resetPinVault,
  updateRecoveryVault,
} from "../src";

import type { PersistedVault, VaultStorage } from "../src";

function memoryStorage(): VaultStorage & { snapshot: () => PersistedVault | undefined } {
  let stored: PersistedVault | undefined;
  return {
    async read() {
      return stored === undefined ? undefined : structuredClone(stored);
    },
    async write(vault) {
      stored = structuredClone(vault);
    },
    async clear() {
      stored = undefined;
    },
    snapshot: () => stored,
  };
}

const credentials = {
  pin: "123456",
  recoveryQuestion: "第一只宠物的名字",
  recoveryAnswer: "mochi-the-cat",
};

const entry = {
  id: "entry-1",
  host: "github.com",
  username: "ada",
  password: "correct horse battery staple",
  tags: ["work"],
  updatedAt: "2026-11-02T00:00:00.000Z",
};

describe("vault service", () => {
  it("creates a vault, saves encrypted entries, and restores them after unlock", async () => {
    const storage = memoryStorage();
    const service = createVaultService(storage);

    const created = await service.createVault(credentials);
    expect(await service.vaultExists()).toBe(true);

    const saved = await service.saveVaultPayload(created.dek, created.vault, { entries: [entry] });
    expect(saved).toBeDefined();

    const persisted = JSON.stringify(storage.snapshot());
    expect(persisted).not.toContain(entry.password);
    expect(persisted).not.toContain(credentials.pin);
    expect(persisted).not.toContain(credentials.recoveryAnswer);

    const unlocked = await createVaultService(storage).unlockWithPin("123456");
    expect(unlocked.ok).toBe(true);
    if (unlocked.ok) {
      expect(unlocked.payload).toEqual({ entries: [entry] });
    }
  });

  it("blocks PIN unlock after repeated wrong PINs until the cooldown passes", async () => {
    let clock = 1_000_000;
    const storage = memoryStorage();
    const service = createVaultService(storage, () => clock);
    await service.createVault(credentials);

    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const result = await service.unlockWithPin("000000");
      expect(result).toMatchObject({
        ok: false,
        reason: "wrong-secret",
        remainingAttempts: 5 - attempt,
      });
    }
    expect(await service.unlockWithPin("000000")).toMatchObject({
      ok: false,
      reason: "cooldown",
    });
    expect(await service.unlockWithPin("123456")).toMatchObject({
      ok: false,
      reason: "cooldown",
    });

    clock += COOLDOWN_MS + 1;
    expect((await service.unlockWithPin("123456")).ok).toBe(true);
  });

  it("preserves recovery attempt counts and cooldown without blocking PIN unlock", async () => {
    let clock = 1_000_000;
    const storage = memoryStorage();
    const service = createVaultService(storage, () => clock);
    await service.createVault(credentials);

    for (const remainingAttempts of [4, 3, 2, 1]) {
      expect(await service.unlockWithRecoveryAnswer("wrong answer")).toMatchObject({
        ok: false,
        reason: "wrong-secret",
        remainingAttempts,
      });
    }
    const cooldownUntil = clock + COOLDOWN_MS;
    expect(await service.unlockWithRecoveryAnswer("wrong answer")).toMatchObject({
      ok: false,
      reason: "cooldown",
      cooldownUntil,
    });
    expect(await service.unlockWithPin(credentials.pin)).toMatchObject({
      ok: true,
    });
    expect(await service.unlockWithRecoveryAnswer(credentials.recoveryAnswer)).toMatchObject({
      ok: false,
      reason: "cooldown",
      cooldownUntil,
    });

    clock = cooldownUntil;
    expect(await service.unlockWithRecoveryAnswer(credentials.recoveryAnswer)).toMatchObject({
      ok: true,
      vault: { recoveryFailCount: 0, recoveryCooldownUntil: undefined },
    });
  });

  it("recovers with the answer, keeps entries, and accepts a new PIN only", async () => {
    const storage = memoryStorage();
    const service = createVaultService(storage);
    const created = await service.createVault(credentials);
    await service.saveVaultPayload(created.dek, created.vault, { entries: [entry] });

    const recovered = await service.unlockWithRecoveryAnswer(credentials.recoveryAnswer);
    expect(recovered.ok).toBe(true);
    if (!recovered.ok) {
      return;
    }
    expect(recovered.payload.entries).toEqual([entry]);

    await service.resetPin({
      dek: recovered.dek,
      vault: recovered.vault,
      pin: "654321",
    });

    expect(await service.unlockWithPin("123456")).toMatchObject({ ok: false });
    const unlocked = await service.unlockWithPin("654321");
    expect(unlocked.ok && unlocked.payload.entries).toEqual([entry]);
  });

  it("rejects invalid PINs and weak recovery answers", async () => {
    const service = createVaultService(memoryStorage());

    await expect(service.createVault({ ...credentials, pin: "12345" })).rejects.toThrow(
      "请输入 6 位数字 PIN 码。",
    );
    await expect(
      service.createVault({ ...credentials, recoveryAnswer: "short" }),
    ).rejects.toThrow();
    await expect(
      service.createVault({
        ...credentials,
        recoveryQuestion: "mochi",
        recoveryAnswer: "mochi-the-cat",
      }),
    ).rejects.toThrow("答案请勿与提示问题过于相似。");
    expect(await service.vaultExists()).toBe(false);
  });

  it("leaves the stored vault unchanged when the session ends during a save", async () => {
    const storage = memoryStorage();
    const service = createVaultService(storage);
    const created = await service.createVault(credentials);

    let checks = 0;
    const saved = await service.saveVaultPayload(
      created.dek,
      created.vault,
      { entries: [entry] },
      () => {
        checks += 1;
        return checks < 2;
      },
    );

    expect(saved).toBeUndefined();
    expect(storage.snapshot()).toEqual(created.vault);
  });
});

describe("pure vault mutations", () => {
  it("computes the next vault without touching storage and stays unlockable", async () => {
    const storage = memoryStorage();
    const created = await createVaultService(storage).createVault(credentials);
    const before = storage.snapshot();

    const withEntries = await encryptVaultPayload(created.dek, created.vault, { entries: [entry] });
    const withNewPin = await resetPinVault({ dek: created.dek, vault: withEntries, pin: "654321" });
    const withNewRecovery = await updateRecoveryVault({
      dek: created.dek,
      vault: withNewPin,
      recoveryQuestion: "新的安全问题",
      recoveryAnswer: "new-answer-1",
    });
    const withSettings = mergeVaultSettings(withNewRecovery, { idleLockMs: 300_000 });

    expect(storage.snapshot()).toEqual(before);

    const reopened = createVaultService({
      read: async () => withSettings,
      async write() {},
      async clear() {},
    });
    const unlocked = await reopened.unlockWithPin("654321");
    expect(unlocked.ok).toBe(true);
    if (unlocked.ok) {
      expect(unlocked.payload).toEqual({ entries: [entry] });
    }
    expect(withSettings.recoveryQuestion).toBe("新的安全问题");
    expect(withSettings.settings).toEqual({ ...created.vault.settings, idleLockMs: 300_000 });
    await expect(reopened.unlockWithPin("123456")).resolves.toMatchObject({ ok: false });
  });
});
