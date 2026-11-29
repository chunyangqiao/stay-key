import { createVaultService } from "@stay-key/core";

import { chromeVaultStorage } from "./vault-storage";

export { loadVaultPayload } from "@stay-key/core";
export type { UnlockResult } from "@stay-key/core";

const vaultService = createVaultService(chromeVaultStorage);

export const {
  vaultExists,
  createVault,
  unlockWithMasterPassword,
  unlockWithRecoveryAnswer,
  resetMasterPassword,
  updateRecoveryCredentials,
  readRecoveryQuestion,
  saveVaultPayload,
  updateVaultSettings,
} = vaultService;
