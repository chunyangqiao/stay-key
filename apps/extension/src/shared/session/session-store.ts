import { create } from "zustand";

import { chromeVaultSession } from "./session-persistence";
import {
  resetMasterPassword,
  saveVaultPayload,
  updateRecoveryCredentials,
  updateVaultSettings,
} from "../vault/vault";

import type { PersistedVault, VaultPayload, VaultSettings } from "@stay-key/core";

export const {
  stamp: sessionStamp,
  isCurrent: sessionIsCurrent,
  observeRemoval: forgetUnlockedSession,
  checkIdleLock,
  runUnlocked: runVaultOperation,
} = chromeVaultSession;

export const useSessionStore = create(() => ({
  ...chromeVaultSession.getState(),
  hydrate: chromeVaultSession.hydrate,
  setUnlockedSession: chromeVaultSession.setUnlockedSession,
  lock: chromeVaultSession.lock,
  touchActivity: chromeVaultSession.touchActivity,
}));

chromeVaultSession.subscribe((state) => useSessionStore.setState(state));

export async function sessionIsAuthorized(stamp: number): Promise<boolean> {
  return (await runVaultOperation(stamp, async () => true)) === true;
}

export async function saveSessionPayload(
  payload: VaultPayload,
  stamp: number,
  { cancelOnLock = false } = {},
): Promise<boolean> {
  return (
    (await runVaultOperation(stamp, async ({ dek, vault }) => {
      const stillCurrent = cancelOnLock ? () => sessionIsCurrent(stamp) : undefined;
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
  const stamp = sessionStamp();
  return (
    (await runVaultOperation(stamp, async (active) => {
      const next = await update(active, () => sessionIsCurrent(stamp));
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

export function resetSessionPin(masterPassword: string): Promise<boolean> {
  return updateSessionVault(({ dek, vault }, stillCurrent) =>
    resetMasterPassword({ dek, vault, masterPassword }, stillCurrent),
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
