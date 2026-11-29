import { createVaultService } from "@stay-key/core";

import { chromeVaultStorage } from "./vault-storage";
import { chromeSessionStorage } from "../session/session-persistence";

export { loadVaultPayload } from "@stay-key/core";
export type { UnlockResult } from "@stay-key/core";

const vaultService = createVaultService(chromeVaultStorage);

export const {
  vaultExists,
  resetMasterPassword,
  updateRecoveryCredentials,
  readRecoveryQuestion,
  saveVaultPayload,
  updateVaultSettings,
} = vaultService;

export const createVault: typeof vaultService.createVault = (input) =>
  chromeSessionStorage.runExclusive(() => vaultService.createVault(input));

export const unlockWithMasterPassword: typeof vaultService.unlockWithMasterPassword = (pin) =>
  chromeSessionStorage.runExclusive(() => vaultService.unlockWithMasterPassword(pin));

export const unlockWithRecoveryAnswer: typeof vaultService.unlockWithRecoveryAnswer = (answer) =>
  chromeSessionStorage.runExclusive(() => vaultService.unlockWithRecoveryAnswer(answer));
