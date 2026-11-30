import {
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
import { writePersistedVault } from "../vault/vault-storage";
import { chromeVaultSession } from "./session-persistence";

import type { DesktopConnection } from "../sync/desktop-connection";
import type { PersistedVault, VaultPayload, VaultSettings } from "@stay-key/core";
import type { SyncEnvelope } from "@stay-key/protocol";

export async function sessionIsAuthorized(stamp: number): Promise<boolean> {
  return (await chromeVaultSession.runUnlocked(stamp, async () => true)) === true;
}

export async function saveSessionPayload(
  payload: VaultPayload,
  stamp: number,
  { cancelOnLock = false } = {},
): Promise<boolean> {
  return (
    (await chromeVaultSession.runUnlocked(stamp, async ({ dek, vault }) => {
      const stillCurrent = cancelOnLock ? () => chromeVaultSession.isCurrent(stamp) : undefined;
      const next = await saveVaultPayload(dek, vault, payload, stillCurrent);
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
): Promise<SyncEnvelope> {
  const result = await connection.submit(vault, { authChanged });
  if (!result.ok) {
    if (result.reason === "conflict") {
      throw new Error("保险库已在其他客户端更新，已刷新最新数据，请重试。");
    }
    if (result.reason === "incompatible") {
      throw new Error("同步协议不兼容，请升级 Desktop 与扩展后重试。");
    }
    throw new Error("Desktop 不可用，无法保存，请恢复连接后重试。");
  }
  await writePersistedVault(result.envelope.vault);
  return result.envelope;
}

async function submitSessionUpdate(
  connection: DesktopConnection,
  compute: (active: { dek: CryptoKey; vault: PersistedVault }) => Promise<PersistedVault>,
  authChanged: boolean,
  apply: (committed: SyncEnvelope, stamp: number) => void,
): Promise<boolean> {
  const stamp = chromeVaultSession.stamp();
  return (
    (await chromeVaultSession.runUnlocked(stamp, async (active) => {
      const next = await compute(active);
      if (!chromeVaultSession.isCurrent(stamp)) {
        return false;
      }
      const committed = await commitVault(connection, next, authChanged);
      apply(committed, stamp);
      return true;
    })) ?? false
  );
}

export function submitSessionPayload(
  payload: VaultPayload,
  connection: DesktopConnection,
): Promise<boolean> {
  return submitSessionUpdate(
    connection,
    ({ dek, vault }) => encryptVaultPayload(dek, vault, payload),
    false,
    (committed, stamp) => chromeVaultSession.applyPayload(payload, committed.vault, stamp),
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
    (committed, stamp) => chromeVaultSession.applyVault(committed.vault, stamp),
  );
}

export function submitSessionPin(pin: string, connection: DesktopConnection): Promise<boolean> {
  return submitSessionUpdate(
    connection,
    ({ dek, vault }) => resetPinVault({ dek, vault, pin }),
    true,
    (committed, stamp) => chromeVaultSession.applyVault(committed.vault, stamp),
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
    (committed, stamp) => chromeVaultSession.applyVault(committed.vault, stamp),
  );
}
