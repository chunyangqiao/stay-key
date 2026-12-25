import {
  assertCurrentEntries,
  encryptVaultPayload,
  mergeVaultSettings,
  resetPinVault,
  updateRecoveryVault,
} from "@stay-key/core";

import {
  resetPin,
  saveVaultPayload,
  updateRecoveryCredentials,
  updateVaultSettings,
} from "../vault/vault";
import { chromeVaultSession } from "./session-persistence";

import type { DesktopConnection } from "../sync/desktop-connection";
import type { PersistedVault, VaultEntry, VaultPayload, VaultSettings } from "@stay-key/core";

export async function saveSessionPayload(
  payload: VaultPayload,
  stamp: number,
  baseEntries: VaultEntry[] | undefined,
): Promise<boolean> {
  return (
    (await chromeVaultSession.runUnlocked(stamp, async ({ dek, vault, payload: current }) => {
      assertCurrentEntries(current.entries, baseEntries);
      const next = await saveVaultPayload(dek, vault, payload, () =>
        chromeVaultSession.isCurrent(stamp),
      );
      if (!next) {
        return false;
      }
      chromeVaultSession.applyPayload(payload, next, stamp);
      return true;
    })) ?? false
  );
}

async function updateSessionVault(
  update: (
    active: { dek: CryptoKey; vault: PersistedVault },
    stillCurrent: () => boolean,
  ) => Promise<PersistedVault | undefined>,
): Promise<boolean> {
  const stamp = chromeVaultSession.stamp();
  return (
    (await chromeVaultSession.runUnlocked(stamp, async (active) => {
      const next = await update(active, () => chromeVaultSession.isCurrent(stamp));
      if (!next) {
        return false;
      }
      chromeVaultSession.applyVault(next, stamp);
      return true;
    })) ?? false
  );
}

export function updateSessionSettings(partial: Partial<VaultSettings>): Promise<boolean> {
  return updateSessionVault((_, stillCurrent) => updateVaultSettings(partial, stillCurrent));
}

export function resetSessionPin(pin: string): Promise<boolean> {
  return updateSessionVault(({ dek, vault }, stillCurrent) =>
    resetPin({ dek, vault, pin }, stillCurrent),
  );
}

export function updateSessionRecoveryCredentials(
  recoveryQuestion: string,
  recoveryAnswer: string,
): Promise<boolean> {
  return updateSessionVault(({ dek, vault }, stillCurrent) =>
    updateRecoveryCredentials({ dek, vault, recoveryQuestion, recoveryAnswer }, stillCurrent),
  );
}

async function commitVault(
  connection: DesktopConnection,
  vault: PersistedVault,
  authChanged: boolean,
  baseSyncRevision: number,
): Promise<void> {
  const result = await connection.submit(vault, { authChanged, baseSyncRevision });
  if (!result.ok) {
    if (result.reason === "conflict") {
      throw new Error("保险库已在其他客户端更新，保存未提交。");
    }
    if (result.reason === "incompatible") {
      throw new Error("同步协议不兼容，请升级 Desktop 与扩展后重试。");
    }
    throw new Error("Desktop 不可用，无法保存，请恢复连接后重试。");
  }
}

async function submitSessionUpdate(
  connection: DesktopConnection,
  compute: (active: {
    dek: CryptoKey;
    vault: PersistedVault;
    payload: VaultPayload;
  }) => Promise<PersistedVault>,
  authChanged: boolean,
): Promise<boolean> {
  const stamp = chromeVaultSession.stamp();
  const baseSyncRevision = connection.getAppliedSyncRevision();
  const next = await chromeVaultSession.runUnlocked(stamp, compute);
  if (next === undefined || !chromeVaultSession.isCurrent(stamp)) {
    return false;
  }
  // A conflict refresh can lock the session or re-decrypt the vault, so it must run outside the session lock.
  await commitVault(connection, next, authChanged, baseSyncRevision);
  return true;
}

export function submitSessionPayload(
  payload: VaultPayload,
  connection: DesktopConnection,
  baseEntries: VaultEntry[] | undefined,
): Promise<boolean> {
  return submitSessionUpdate(
    connection,
    ({ dek, vault, payload: current }) => {
      assertCurrentEntries(current.entries, baseEntries);
      return encryptVaultPayload(dek, vault, payload);
    },
    false,
  );
}

export function submitSessionSettings(
  partial: Partial<VaultSettings>,
  connection: DesktopConnection,
): Promise<boolean> {
  return submitSessionUpdate(
    connection,
    async ({ vault }) => mergeVaultSettings(vault, partial),
    false,
  );
}

export function submitSessionPin(pin: string, connection: DesktopConnection): Promise<boolean> {
  return submitSessionUpdate(
    connection,
    ({ dek, vault }) => resetPinVault({ dek, vault, pin }),
    true,
  );
}

export function submitSessionRecoveryCredentials(
  recoveryQuestion: string,
  recoveryAnswer: string,
  connection: DesktopConnection,
): Promise<boolean> {
  return submitSessionUpdate(
    connection,
    ({ dek, vault }) => updateRecoveryVault({ dek, vault, recoveryQuestion, recoveryAnswer }),
    true,
  );
}
