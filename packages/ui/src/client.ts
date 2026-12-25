import {
  DEFAULT_CLIPBOARD_CLEAR_MS,
  DEFAULT_CURRENT_SITE_SEGMENT_ENABLED,
  DEFAULT_IDLE_LOCK_MS,
  DEFAULT_LIST_MASK_ENABLED,
} from "@stay-key/core";

import type { VaultEntry, VaultSettings } from "@stay-key/core";
import type { MigrationSource, SyncConflict } from "@stay-key/protocol";

export type SyncStatus = "local-only" | "unpaired" | "connecting" | "connected" | "disconnected";
export type LockReason = "user" | "idle" | "system";

export const MIGRATION_FAILURE_REASONS = [
  "busy",
  "declined",
  "cancelled",
  "invalid",
  "incompatible",
  "unavailable",
] as const;
export type MigrationFailureReason = (typeof MIGRATION_FAILURE_REASONS)[number];
export type MigrationDecision = "adopt-extension" | "keep-desktop" | "cancel";

export type MigrationState =
  | { status: "required" }
  | {
      status: "pending";
      migrationId: string;
      clientName?: string;
      receivedAt?: number;
    }
  | { status: "failed"; reason: MigrationFailureReason }
  | { status: "completed"; source: MigrationSource };

export type PairDesktopResult =
  | { ok: true }
  | {
      ok: false;
      error:
        | "invalid-code"
        | "expired-code"
        | "used-code"
        | "invalid-request"
        | "unavailable"
        | "service-unavailable";
    };

type PairingCode = {
  value: string;
  expiresAt: number;
};

export type PairedClientSummary = {
  clientId: string;
  clientName: string;
  pairedAt: number;
  lastConnectedAt?: number;
  lastSyncedAt?: number;
  connected: boolean;
  syncStatus: "no-vault" | "pending" | "up-to-date";
};

export type PairingState = {
  serviceAvailable: boolean;
  credentialStorageAvailable: boolean;
  code?: PairingCode;
  clients: PairedClientSummary[];
};

export type CreatePairingCodeResult =
  | { ok: true; code: PairingCode }
  | { ok: false; error: { code: "pairing-unavailable" } };

export type StayKeyAppInfo = {
  version: string;
  brandIconUrl: string;
  smallIconUrl: string;
  supportsCurrentSite: boolean;
  supportsShortcuts: boolean;
};

export type StayKeyState = {
  hydrated: boolean;
  hasVault: boolean;
  unlocked: boolean;
  migrationAuthorized: boolean;
  sessionId?: string;
  lockReason?: LockReason;
  activeHost?: string;
  entries: VaultEntry[];
  settings: VaultSettings;
  recoveryQuestion?: string;
  pinCooldownUntil?: number;
  recoveryCooldownUntil?: number;
  sync: {
    status: SyncStatus;
    readOnly?: boolean;
    cachedAt?: number;
    conflict?: SyncConflict;
    incompatible?: boolean;
  };
  pairing?: PairingState;
  migration?: MigrationState;
  appInfo: StayKeyAppInfo;
};

export type UnlockOutcome =
  | { ok: true }
  | {
      ok: false;
      reason: "wrong-secret" | "cooldown" | "missing-vault" | "stale-session";
      remainingAttempts?: number;
      cooldownUntil?: number;
    };

type CreateVaultInput = {
  pin: string;
  recoveryQuestion: string;
  recoveryAnswer: string;
};

export function createInitialState(appInfo: StayKeyAppInfo): StayKeyState {
  return {
    hydrated: false,
    hasVault: false,
    unlocked: false,
    migrationAuthorized: false,
    sessionId: undefined,
    lockReason: undefined,
    activeHost: undefined,
    entries: [],
    settings: {
      idleLockMs: DEFAULT_IDLE_LOCK_MS,
      clipboardClearMs: DEFAULT_CLIPBOARD_CLEAR_MS,
      listMaskEnabled: DEFAULT_LIST_MASK_ENABLED,
      currentSiteSegmentEnabled: DEFAULT_CURRENT_SITE_SEGMENT_ENABLED,
    },
    recoveryQuestion: undefined,
    pinCooldownUntil: undefined,
    recoveryCooldownUntil: undefined,
    sync: { status: "local-only" },
    appInfo,
  };
}

export type StayKeyClient = {
  getSnapshot(): StayKeyState;
  subscribe(listener: () => void): () => void;
  hydrate(): Promise<void>;
  createVault(input: CreateVaultInput): Promise<void>;
  unlockWithPin(pin: string): Promise<UnlockOutcome>;
  unlockWithRecoveryAnswer(answer: string): Promise<UnlockOutcome>;
  lock(): Promise<void>;
  touchActivity(): Promise<boolean>;
  checkIdleLock(): Promise<boolean>;
  watchActivity(listener: () => void): () => void;
  saveEntries(
    entries: VaultEntry[],
    sessionId: string,
    baseEntries?: VaultEntry[],
  ): Promise<boolean>;
  updateSettings(partial: Partial<VaultSettings>): Promise<boolean>;
  resetPin(pin: string): Promise<boolean>;
  resetVault?(sessionId: string): Promise<boolean>;
  updateRecoveryCredentials(question: string, answer: string): Promise<boolean>;
  authorizeMigration?(): Promise<void>;
  createPairingCode?(): Promise<CreatePairingCodeResult>;
  renamePairedClient?(clientId: string, clientName: string, sessionId: string): Promise<void>;
  revokePairedClient?(clientId: string, sessionId: string): Promise<void>;
  pairDesktop?(code: string): Promise<PairDesktopResult>;
  refreshSync?(): Promise<void>;
  resolveMigration?(decision: MigrationDecision): Promise<boolean>;
  refreshMigration?(): Promise<void>;
  retryMigration?(): Promise<void>;
  isAuthorized(sessionId: string): Promise<boolean>;
  copyText(value: string): Promise<void>;
  getActiveHost(): Promise<string | undefined>;
  readEntryFile(sessionId: string): Promise<string | undefined>;
  writeEntryFile(sessionId: string): Promise<boolean>;
  getAppInfo(): Promise<StayKeyAppInfo>;
  getActionShortcut(): Promise<string | undefined>;
  openShortcutsPage(): Promise<boolean>;
  openExternalUrl(url: string): Promise<void>;
};
