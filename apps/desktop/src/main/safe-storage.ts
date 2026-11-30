import { safeStorage } from "electron";

import type { CredentialProtector } from "./client-credentials";

export function createSafeStorageProtector(
  platform: NodeJS.Platform = process.platform,
): CredentialProtector {
  return {
    isAvailable() {
      if (!safeStorage.isEncryptionAvailable()) {
        return false;
      }
      // basic_text obfuscates with a hardcoded key, so it is not an OS credential store.
      return platform !== "linux" || safeStorage.getSelectedStorageBackend() !== "basic_text";
    },
    encrypt: (value) => safeStorage.encryptString(value),
    decrypt: (value) => safeStorage.decryptString(value),
  };
}
