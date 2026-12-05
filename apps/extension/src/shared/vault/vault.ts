import { createVaultService } from "@stay-key/core";

import { chromeSessionStorage } from "../session/session-persistence";
import { chromeVaultStorage } from "./vault-storage";

const vaultService = createVaultService(chromeVaultStorage);

export const { resetPin, updateRecoveryCredentials, saveVaultPayload, updateVaultSettings } =
  vaultService;

export const unlockWithPin: typeof vaultService.unlockWithPin = (pin) =>
  chromeSessionStorage.runExclusive(() => vaultService.unlockWithPin(pin));

export const unlockWithRecoveryAnswer: typeof vaultService.unlockWithRecoveryAnswer = (answer) =>
  chromeSessionStorage.runExclusive(() => vaultService.unlockWithRecoveryAnswer(answer));
