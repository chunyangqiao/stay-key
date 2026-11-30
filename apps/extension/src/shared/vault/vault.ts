import { createVaultService } from "@stay-key/core";

import { chromeSessionStorage } from "../session/session-persistence";
import { chromeVaultStorage } from "./vault-storage";

export { loadVaultPayload } from "@stay-key/core";
export type { UnlockResult } from "@stay-key/core";

const vaultService = createVaultService(chromeVaultStorage);

export const {
  vaultExists,
  resetPin,
  updateRecoveryCredentials,
  readRecoveryQuestion,
  saveVaultPayload,
  updateVaultSettings,
} = vaultService;

export const createVault: typeof vaultService.createVault = (input) =>
  chromeSessionStorage.runExclusive(() => vaultService.createVault(input));

export const unlockWithPin: typeof vaultService.unlockWithPin = (pin) =>
  chromeSessionStorage.runExclusive(() => vaultService.unlockWithPin(pin));

export const unlockWithRecoveryAnswer: typeof vaultService.unlockWithRecoveryAnswer = (answer) =>
  chromeSessionStorage.runExclusive(() => vaultService.unlockWithRecoveryAnswer(answer));
