import { create } from "zustand";

import { chromeVaultSession } from "./session-persistence";
import { saveVaultPayload, updateVaultSettings } from "../vault/vault";

import type { VaultPayload, VaultSettings } from "@stay-key/core";

export const {
  stamp: sessionStamp,
  isCurrent: sessionIsCurrent,
  invalidate: forgetUnlockedSession,
  checkIdleLock,
} = chromeVaultSession;

export const useSessionStore = create(() => ({
  ...chromeVaultSession.getState(),
  hydrate: chromeVaultSession.hydrate,
  setUnlockedSession: chromeVaultSession.setUnlockedSession,
  lock: chromeVaultSession.lock,
  touchActivity: chromeVaultSession.touchActivity,
  applyVault: chromeVaultSession.applyVault,
}));

chromeVaultSession.subscribe((state) => useSessionStore.setState(state));

export async function saveSessionPayload(payload: VaultPayload, stamp: number): Promise<boolean> {
  const { dek, vault } = chromeVaultSession.getState();
  if (!sessionIsCurrent(stamp) || !dek || !vault) {
    return false;
  }
  const next = await saveVaultPayload(dek, vault, payload, () => sessionIsCurrent(stamp));
  return next !== undefined && chromeVaultSession.applyPayload(payload, next, stamp);
}

export async function updateSessionSettings(partial: Partial<VaultSettings>): Promise<boolean> {
  const stamp = sessionStamp();
  if (!sessionIsCurrent(stamp)) {
    return false;
  }
  const next = await updateVaultSettings(partial, () => sessionIsCurrent(stamp));
  return next !== undefined && chromeVaultSession.applyVault(next, stamp);
}
