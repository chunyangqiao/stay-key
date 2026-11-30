import {
  resetPin,
  saveVaultPayload,
  updateRecoveryCredentials,
  updateVaultSettings,
} from "../vault/vault";
import { chromeVaultSession } from "./session-persistence";

import type { PersistedVault, VaultPayload, VaultSettings } from "@stay-key/core";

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
