import { PERSISTED_VAULT_VERSION } from "./constants";

export type CipherBlob = {
  iv: string;
  ciphertext: string;
};

export type VaultSettings = {
  idleLockMs: number;
  clipboardClearMs: number;
  /** When false, home list shows usernames unmasked. Default true. */
  listMaskEnabled?: boolean;
  /** When false, home hides 当前站 / 其他 segments. Default true. */
  currentSiteSegmentEnabled?: boolean;
};

export type VaultEntry = {
  id: string;
  host: string;
  username: string;
  password: string;
  tags: string[];
  updatedAt: string;
};

export type VaultPayload = {
  entries: VaultEntry[];
};

/** Where the encrypted vault is persisted; each client supplies its own adapter. */
export type VaultStorage = {
  read: () => Promise<PersistedVault | undefined>;
  write: (vault: PersistedVault) => Promise<void>;
  clear: () => Promise<void>;
};

/** V1 retains its original `master` field names for PIN data on disk. */
export type PersistedVault = {
  version: typeof PERSISTED_VAULT_VERSION;
  masterSalt: string;
  recoverySalt: string;
  recoveryQuestion: string;
  wrappedDekByMaster: CipherBlob;
  wrappedDekByRecovery: CipherBlob;
  payload: CipherBlob;
  masterFailCount: number;
  masterCooldownUntil?: number | undefined;
  recoveryFailCount: number;
  recoveryCooldownUntil?: number | undefined;
  settings: VaultSettings;
};
