import { createVaultService } from "@stay-key/core";

import { chromeSessionStorage } from "../session/session-persistence";
import { chromeVaultStorage } from "./vault-storage";

const vaultService = createVaultService(chromeVaultStorage);

export const { resetPin, updateRecoveryCredentials, saveVaultPayload, updateVaultSettings } =
  vaultService;

export function unlockWithPin(pin: string) {
  return chromeSessionStorage.runExclusive(() => vaultService.unlockWithPin(pin));
}

export function unlockWithRecoveryAnswer(answer: string) {
  return chromeSessionStorage.runExclusive(() => vaultService.unlockWithRecoveryAnswer(answer));
}
