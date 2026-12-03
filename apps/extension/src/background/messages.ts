import {
  DEFAULT_CLIPBOARD_CLEAR_MS,
  DEFAULT_CURRENT_SITE_SEGMENT_ENABLED,
  DEFAULT_IDLE_LOCK_MS,
  DEFAULT_LIST_MASK_ENABLED,
  vaultEntrySchema,
  vaultSettingsSchema,
} from "@stay-key/core";
import { partitionSettingsUpdate } from "@stay-key/ui/settings-options";
import { z } from "zod";

import { readActiveTabHost } from "@/shared/chrome/active-tab";
import { copySecret } from "@/shared/chrome/clipboard";
import {
  openChromeShortcutsPage,
  openExternalUrl,
  readActionShortcut,
} from "@/shared/chrome/open-chrome-page";
import {
  CLIENT_MESSAGE_CHANNEL,
  type ClientEvent,
  type ClientRequest,
  type ClientResponse,
  type ClientResult,
} from "@/shared/client-messages";
import {
  resetSessionPin,
  saveSessionPayload,
  submitSessionPayload,
  submitSessionPin,
  submitSessionRecoveryCredentials,
  submitSessionSettings,
  updateSessionRecoveryCredentials,
  updateSessionSettings,
} from "@/shared/session/session-operations";
import {
  chromeVaultSession,
  watchChromeSessionRemoval,
} from "@/shared/session/session-persistence";
import { chromeDesktopConnection } from "@/shared/sync/chrome-desktop-connection";
import {
  chromeDesktopMigration,
  readMigrationRecord,
} from "@/shared/sync/chrome-desktop-migration";
import { vaultFingerprint } from "@/shared/sync/vault-fingerprint";
import { createVault, unlockWithPin, unlockWithRecoveryAnswer } from "@/shared/vault/vault";
import { readPersistedVault } from "@/shared/vault/vault-storage";

import { readPreferences, writePreferences } from "./preferences";

import type { ExtensionPreferences } from "./preferences";
import type { DesktopConnection } from "@/shared/sync/desktop-connection";
import type { DesktopMigration } from "@/shared/sync/desktop-migration";
import type { LockReason, StayKeyAppInfo, StayKeyState, SyncStatus } from "@stay-key/ui/client";

const requestSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("hydrate") }),
  z.object({
    type: z.literal("create-vault"),
    input: z.object({
      pin: z.string(),
      recoveryQuestion: z.string(),
      recoveryAnswer: z.string(),
    }),
  }),
  z.object({ type: z.literal("unlock-pin"), pin: z.string() }),
  z.object({ type: z.literal("unlock-recovery"), answer: z.string() }),
  z.object({ type: z.literal("lock") }),
  z.object({ type: z.literal("touch-activity") }),
  z.object({ type: z.literal("check-idle-lock") }),
  z.object({
    type: z.literal("save-entries"),
    entries: z.array(vaultEntrySchema),
    sessionId: z.string(),
  }),
  z.object({ type: z.literal("update-settings"), partial: vaultSettingsSchema.partial() }),
  z.object({ type: z.literal("reset-pin"), pin: z.string() }),
  z.object({ type: z.literal("update-recovery"), question: z.string(), answer: z.string() }),
  z.object({ type: z.literal("is-authorized"), sessionId: z.string() }),
  z.object({ type: z.literal("pair-desktop"), code: z.string() }),
  z.object({ type: z.literal("refresh-sync") }),
  z.object({ type: z.literal("refresh-migration") }),
  z.object({ type: z.literal("retry-migration") }),
  z.object({ type: z.literal("copy-text"), value: z.string() }),
  z.object({ type: z.literal("get-active-host") }),
  z.object({ type: z.literal("get-app-info") }),
  z.object({ type: z.literal("get-action-shortcut") }),
  z.object({ type: z.literal("open-shortcuts") }),
  z.object({ type: z.literal("open-url"), url: z.string() }),
]);

let activeHost: string | undefined;
let lockReason: LockReason | undefined;
let preferences: ExtensionPreferences | undefined;
let activeConnection: DesktopConnection = chromeDesktopConnection;
let activeMigration: DesktopMigration = chromeDesktopMigration;
const REVISION_KEY = "stay-key.client-revision";
let revision = 0;
let revisionQueue = Promise.resolve();
let operationQueue = Promise.resolve();

function enqueue<T>(action: () => Promise<T>): Promise<T> {
  const next = operationQueue.then(action);
  operationQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

const revisionReady = chrome.storage.session.get(REVISION_KEY).then((stored) => {
  const value = stored[REVISION_KEY];
  revision = typeof value === "number" ? value : 0;
});

function allocateRevision(): Promise<number> {
  const next = revisionQueue.then(async () => {
    await revisionReady;
    revision += 1;
    await chrome.storage.session.set({ [REVISION_KEY]: revision });
    return revision;
  });
  revisionQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

function appInfo(): StayKeyAppInfo {
  const manifest = chrome.runtime.getManifest();
  return {
    version: manifest.version_name ?? manifest.version,
    brandIconUrl: "/icon128.png",
    smallIconUrl: "/icon48.png",
  };
}

function syncStatus(): SyncStatus {
  const { status } = activeConnection.getState();
  if (status === "unpaired" && chromeVaultSession.getState().hasVault) {
    return "local-only";
  }
  return status;
}

function syncState(): StayKeyState["sync"] {
  const status = syncStatus();
  const { cachedAt, conflict, incompatible } = activeConnection.getState();
  return {
    status,
    readOnly: status === "connecting" || status === "disconnected" || incompatible === true,
    ...(cachedAt === undefined ? {} : { cachedAt }),
    ...(conflict === undefined ? {} : { conflict }),
    ...(incompatible ? { incompatible: true } : {}),
  };
}

async function writeMode(): Promise<"local" | "sync"> {
  const status = syncStatus();
  if (status === "local-only") {
    return "local";
  }
  if (status !== "connected") {
    throw new Error("Desktop 不可用，扩展处于只读状态。请恢复连接后再修改。");
  }
  const record = await readMigrationRecord();
  if (record?.status !== "completed") {
    throw new Error("请先完成迁移，再修改保险库。");
  }
  if (activeConnection.hasPendingAuthChange()) {
    throw new Error("请先同步 Desktop 中最新的保险库。");
  }
  return "sync";
}

function snapshot(): StayKeyState {
  const state = chromeVaultSession.getState();
  const { revocation } = activeConnection.getState();
  const unlocked = state.unlocked && revocation !== "pending";
  return {
    hydrated: state.hydrated,
    hasVault: state.hasVault,
    unlocked,
    sessionId: unlocked ? state.sessionId : undefined,
    lockReason,
    activeHost,
    entries: unlocked ? (state.payload?.entries ?? []) : [],
    settings: {
      idleLockMs: state.vault?.settings.idleLockMs ?? DEFAULT_IDLE_LOCK_MS,
      clipboardClearMs: state.vault?.settings.clipboardClearMs ?? DEFAULT_CLIPBOARD_CLEAR_MS,
      listMaskEnabled:
        preferences?.listMaskEnabled ??
        state.vault?.settings.listMaskEnabled ??
        DEFAULT_LIST_MASK_ENABLED,
      currentSiteSegmentEnabled:
        preferences?.currentSiteSegmentEnabled ??
        state.vault?.settings.currentSiteSegmentEnabled ??
        DEFAULT_CURRENT_SITE_SEGMENT_ENABLED,
    },
    recoveryQuestion: state.vault?.recoveryQuestion,
    pinCooldownUntil: state.vault?.masterCooldownUntil,
    recoveryCooldownUntil: state.vault?.recoveryCooldownUntil,
    sync: syncState(),
    migration:
      revocation === "cleared"
        ? state.hasVault
          ? { status: "required" }
          : undefined
        : activeMigration.getState(),
    appInfo: appInfo(),
  };
}

function broadcast(): void {
  const state = snapshot();
  if (!state.hydrated) {
    return;
  }
  const event: ClientEvent = {
    type: "state",
    channel: CLIENT_MESSAGE_CHANNEL,
    revision,
    state,
  };
  void chrome.runtime.sendMessage(event).catch(() => undefined);
}

export function lockVault(reason: LockReason): Promise<void> {
  return enqueue(() => lockVaultNow(reason));
}

async function lockVaultNow(reason: LockReason): Promise<void> {
  await revisionReady;
  if (chromeVaultSession.getState().unlocked) {
    await allocateRevision();
    lockReason = reason;
  }
  await chromeVaultSession.lock();
}

export function checkVaultIdleLock(touch = false): Promise<boolean> {
  return enqueue(() => checkVaultIdleLockNow(touch));
}

async function checkVaultIdleLockNow(touch: boolean): Promise<boolean> {
  await revisionReady;
  if (chromeVaultSession.getState().unlocked) {
    await allocateRevision();
  }
  const locked = await (touch
    ? chromeVaultSession.touchActivity()
    : chromeVaultSession.checkIdleLock());
  if (locked) {
    lockReason = "idle";
    broadcast();
  }
  return locked;
}

const revisionedRequests = new Set<ClientRequest["type"]>([
  "hydrate",
  "create-vault",
  "unlock-pin",
  "unlock-recovery",
  "save-entries",
  "update-settings",
  "reset-pin",
  "update-recovery",
  "get-active-host",
  "pair-desktop",
  "refresh-sync",
  "refresh-migration",
  "retry-migration",
]);

async function authUpdatePending(): Promise<boolean> {
  if (activeConnection.getState().revocation === "pending") {
    return true;
  }
  if (!activeConnection.hasPendingAuthChange()) {
    return false;
  }
  const migration = await readMigrationRecord();
  return migration?.status === "completed" && activeConnection.hasPendingAuthChange();
}

async function handle(request: ClientRequest): Promise<ClientResult> {
  if (revisionedRequests.has(request.type)) {
    await allocateRevision();
  }
  switch (request.type) {
    case "hydrate":
      preferences = await readPreferences();
      await chromeVaultSession.hydrate();
      return undefined;
    case "create-vault": {
      if (syncStatus() !== "local-only") {
        throw new Error("请先在 Desktop 中生成配对码，并在此扩展完成连接。");
      }
      lockReason = undefined;
      const stamp = chromeVaultSession.stamp();
      const { dek, vault } = await createVault(request.input);
      await chromeVaultSession.setUnlockedSession({ dek, vault, payload: { entries: [] } }, stamp);
      return undefined;
    }
    case "unlock-pin":
    case "unlock-recovery": {
      if (await authUpdatePending()) {
        return { ok: false, reason: "stale-session" };
      }
      lockReason = undefined;
      const stamp = chromeVaultSession.stamp();
      const unlocked =
        request.type === "unlock-pin"
          ? await unlockWithPin(request.pin)
          : await unlockWithRecoveryAnswer(request.answer);
      if (unlocked.ok) {
        const accepted = await chromeVaultSession.setUnlockedSession(unlocked, stamp, async () => {
          const current = await readPersistedVault();
          return (
            current !== undefined &&
            vaultFingerprint(current) === vaultFingerprint(unlocked.vault) &&
            !(await authUpdatePending())
          );
        });
        return accepted ? { ok: true } : { ok: false, reason: "stale-session" };
      }
      await chromeVaultSession.hydrate();
      return {
        ok: false,
        reason: unlocked.reason,
        remainingAttempts: unlocked.remainingAttempts,
        cooldownUntil: unlocked.cooldownUntil,
      };
    }
    case "lock":
      await lockVaultNow("user");
      return undefined;
    case "touch-activity":
      return checkVaultIdleLockNow(true);
    case "check-idle-lock":
      return checkVaultIdleLockNow(false);
    case "save-entries": {
      const mode = await writeMode();
      const state = chromeVaultSession.getState();
      if (!state.unlocked || state.sessionId !== request.sessionId) {
        return false;
      }
      const stamp = chromeVaultSession.stamp();
      return mode === "local"
        ? saveSessionPayload({ entries: request.entries }, stamp, { cancelOnLock: true })
        : submitSessionPayload({ entries: request.entries }, activeConnection);
    }
    case "update-settings": {
      const { security, display } = partitionSettingsUpdate(request.partial);
      let applied = true;
      if (Object.keys(security).length > 0) {
        const mode = await writeMode();
        applied =
          mode === "local"
            ? await updateSessionSettings(security)
            : await submitSessionSettings(security, activeConnection);
      }
      if (Object.keys(display).length > 0) {
        const vaultSettings = chromeVaultSession.getState().vault?.settings;
        preferences = {
          listMaskEnabled:
            preferences?.listMaskEnabled ??
            vaultSettings?.listMaskEnabled ??
            DEFAULT_LIST_MASK_ENABLED,
          currentSiteSegmentEnabled:
            preferences?.currentSiteSegmentEnabled ??
            vaultSettings?.currentSiteSegmentEnabled ??
            DEFAULT_CURRENT_SITE_SEGMENT_ENABLED,
          ...display,
        };
        await writePreferences(preferences);
        broadcast();
      }
      return applied;
    }
    case "reset-pin": {
      const mode = await writeMode();
      return mode === "local"
        ? resetSessionPin(request.pin)
        : submitSessionPin(request.pin, activeConnection);
    }
    case "update-recovery": {
      const mode = await writeMode();
      return mode === "local"
        ? updateSessionRecoveryCredentials(request.question, request.answer)
        : submitSessionRecoveryCredentials(request.question, request.answer, activeConnection);
    }
    case "is-authorized": {
      if (await authUpdatePending()) {
        return false;
      }
      const state = chromeVaultSession.getState();
      return state.unlocked && state.sessionId === request.sessionId;
    }
    case "pair-desktop": {
      const paired = await activeConnection.pair(request.code);
      if (paired.ok) {
        await activeMigration.start();
      }
      return paired;
    }
    case "refresh-sync":
      await activeConnection.ensureConnected();
      return undefined;
    case "refresh-migration":
      await activeMigration.refresh();
      await syncCompletedMigration(activeConnection);
      return undefined;
    case "retry-migration":
      await activeMigration.retry();
      await syncCompletedMigration(activeConnection);
      return undefined;
    case "copy-text": {
      if (await authUpdatePending()) {
        throw new Error("会话未解锁");
      }
      const copied = await chromeVaultSession.runUnlocked(
        chromeVaultSession.stamp(),
        async ({ vault }) => {
          await copySecret(request.value, vault.settings.clipboardClearMs);
          return true;
        },
      );
      if (!copied) {
        throw new Error("会话未解锁");
      }
      return undefined;
    }
    case "get-active-host":
      activeHost = await readActiveTabHost();
      return activeHost;
    case "get-app-info":
      return appInfo();
    case "get-action-shortcut":
      return await readActionShortcut();
    case "open-shortcuts":
      return (await openChromeShortcutsPage()) === "opened";
    case "open-url":
      await openExternalUrl(request.url);
      return undefined;
  }
}

async function syncCompletedMigration(connection: DesktopConnection): Promise<void> {
  if (connection.hasPendingAuthChange() && (await readMigrationRecord())?.status === "completed") {
    await chromeVaultSession.lock();
    void connection.ensureConnected().catch((error: unknown) => {
      console.error("Could not reconcile the Desktop vault after migration.", error);
    });
  }
}

export function registerVaultMessages(
  options: { connection?: DesktopConnection; migration?: DesktopMigration } = {},
): () => void {
  const connection = options.connection ?? chromeDesktopConnection;
  const migration = options.migration ?? chromeDesktopMigration;
  activeConnection = connection;
  activeMigration = migration;
  const initialized = enqueue(async () => {
    await revisionReady;
    await allocateRevision();
    await connection.init();
    preferences = await readPreferences();
    await migration.init();
    await syncCompletedMigration(connection);
    await chromeVaultSession.hydrate();
  });
  void initialized.catch((error: unknown) => {
    console.error("Could not initialize the vault message adapter.", error);
  });
  const listener = (
    message: unknown,
    _sender: chrome.runtime.MessageSender,
    sendResponse: (response: ClientResponse) => void,
  ): boolean => {
    const parsed = requestSchema.safeParse(message);
    if (!parsed.success) {
      return false;
    }
    const request: ClientRequest = parsed.data;
    void (async () => {
      try {
        await initialized;
        const result = await enqueue(() => handle(request));
        sendResponse({ ok: true, state: snapshot(), result, revision });
      } catch (error) {
        sendResponse({
          ok: false,
          error: error instanceof Error ? error.message : "操作失败",
        });
      }
    })();
    return true;
  };
  const unsubscribe = chromeVaultSession.subscribe(broadcast);
  const stopConnection = connection.subscribe(() => {
    void migration.refresh().catch(() => undefined);
    void allocateRevision()
      .then(() => broadcast())
      .catch(() => undefined);
  });
  const stopMigration = migration.subscribe(() => {
    void allocateRevision()
      .then(() => broadcast())
      .catch(() => undefined);
  });
  const stopWatchingRemoval = watchChromeSessionRemoval((unlockedAt) => {
    void enqueue(async () => {
      await allocateRevision();
      chromeVaultSession.observeRemoval(unlockedAt);
    });
  });
  chrome.runtime.onMessage.addListener(listener);
  return () => {
    unsubscribe();
    stopConnection();
    stopMigration();
    stopWatchingRemoval();
    chrome.runtime.onMessage.removeListener(listener);
    if (activeConnection === connection) {
      activeConnection = chromeDesktopConnection;
    }
    if (activeMigration === migration) {
      activeMigration = chromeDesktopMigration;
    }
  };
}
