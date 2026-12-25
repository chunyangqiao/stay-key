import { readFile } from "node:fs/promises";

import {
  assertCurrentEntries,
  createSerialQueue,
  createVaultService,
  createVaultSession,
  DEFAULT_CLIPBOARD_CLEAR_MS,
  DEFAULT_CURRENT_SITE_SEGMENT_ENABLED,
  DEFAULT_IDLE_LOCK_MS,
  DEFAULT_LIST_MASK_ENABLED,
  serializeEntryFile,
  vaultEntrySchema,
  vaultSettingsSchema,
} from "@stay-key/core";
import { panelPaths } from "@stay-key/ui/paths";
import { partitionSettingsUpdate } from "@stay-key/ui/settings-options";
import { z } from "zod";

import { CLIENT_MESSAGE_CHANNEL } from "@/shared/client-messages";

import { saveDesktopEntryFile } from "./entry-file";

import type { EnvelopeStorage } from "./envelope-storage";
import type { MigrationManager } from "./migration";
import type { PairingManager } from "./pairing";
import type { DesktopPreferences, PreferencesStorage } from "./preferences-storage";
import type {
  ClientEvent,
  ClientRequest,
  ClientResponse,
  ClientResult,
} from "@/shared/client-messages";
import type {
  PersistedVault,
  VaultEntry,
  VaultPayload,
  VaultSessionStorage,
  VaultStorage,
} from "@stay-key/core";
import type { SyncEnvelope } from "@stay-key/protocol";
import type { LockReason, StayKeyAppInfo, StayKeyState } from "@stay-key/ui/client";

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
    baseEntries: z.array(vaultEntrySchema).optional(),
  }),
  z.object({ type: z.literal("update-settings"), partial: vaultSettingsSchema.partial() }),
  z.object({ type: z.literal("reset-pin"), pin: z.string() }),
  z.object({ type: z.literal("reset-vault"), sessionId: z.string() }),
  z.object({ type: z.literal("update-recovery"), question: z.string(), answer: z.string() }),
  z.object({ type: z.literal("authorize-migration") }),
  z.object({ type: z.literal("create-pairing-code") }),
  z.object({
    type: z.literal("rename-paired-client"),
    clientId: z.string().min(1),
    clientName: z.string().trim().min(1).max(64),
    sessionId: z.string(),
  }),
  z.object({
    type: z.literal("revoke-paired-client"),
    clientId: z.string().min(1),
    sessionId: z.string(),
  }),
  z.object({
    type: z.literal("resolve-migration"),
    decision: z.enum(["adopt-extension", "keep-desktop", "cancel"]),
  }),
  z.object({ type: z.literal("is-authorized"), sessionId: z.string() }),
  z.object({ type: z.literal("read-entry-file"), sessionId: z.string() }),
  z.object({ type: z.literal("write-entry-file"), sessionId: z.string() }),
  z.object({ type: z.literal("copy-text"), value: z.string() }),
  z.object({ type: z.literal("get-active-host") }),
  z.object({ type: z.literal("get-app-info") }),
  z.object({ type: z.literal("get-last-page") }),
  z.object({ type: z.literal("save-last-page"), path: z.string() }),
  z.object({ type: z.literal("get-action-shortcut") }),
  z.object({ type: z.literal("open-shortcuts") }),
  z.object({ type: z.literal("open-url"), url: z.string() }),
]);

function externalUrl(value: string): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return undefined;
  }
  return url.href;
}

const APP_PATHS = new Set<string>([
  panelPaths.home,
  panelPaths.settings,
  panelPaths.settingsSecurity,
  panelPaths.settingsClipboard,
  panelPaths.settingsAbout,
  panelPaths.settingsRecovery,
  panelPaths.settingsReset,
  panelPaths.settingsPairing,
]);

export type ClientHostPorts = {
  getAppInfo(): StayKeyAppInfo;
  openExternalUrl(url: string): Promise<void>;
  copySecret(value: string, clearAfterMs: number): Promise<void>;
  selectEntryFileToOpen(): Promise<string | undefined>;
  selectEntryFileToSave(): Promise<string | undefined>;
  userDataDir: string;
  vaultStorage: VaultStorage;
  sessionStorage: VaultSessionStorage;
  preferences: PreferencesStorage;
  pairing?: PairingManager;
  migrations?: MigrationManager;
  envelopes?: EnvelopeStorage;
  serializeVault?: <T>(action: () => Promise<T>) => Promise<T>;
  withAuthRevisionBump?: <T>(action: () => Promise<T>) => Promise<T>;
  clearMigrationArchives?: () => Promise<void>;
  now?(): number;
};

export type ClientHost = {
  handle(payload: unknown): Promise<ClientResponse>;
  lock(reason: LockReason): Promise<void>;
  checkIdleLock(): Promise<boolean>;
  subscribe(listener: (event: ClientEvent) => void): () => void;
};

export function createClientHost(ports: ClientHostPorts): ClientHost {
  const now = ports.now ?? Date.now;
  const vaultService = createVaultService(ports.vaultStorage, now);
  const session = createVaultSession(ports.sessionStorage, ports.vaultStorage.read, now);
  const listeners = new Set<(event: ClientEvent) => void>();
  let lockReason: LockReason | undefined;
  let pendingLocks = 0;
  let revision = 0;
  let migrationAuthorized = false;
  let preferences: DesktopPreferences | undefined;
  const enqueue = createSerialQueue();
  // A native picker or a slow filesystem must not hold up locking the vault.
  const enqueueEntryFile = createSerialQueue();

  async function ensurePreferences(): Promise<DesktopPreferences> {
    preferences ??= await ports.preferences.read();
    return preferences;
  }

  async function ensureHydrated(force = false): Promise<void> {
    if (session.getState().hydrated && !force) {
      return;
    }
    await ensurePreferences();
    const syncState = await ports.envelopes?.readState();
    await session.hydrate();
    ports.pairing?.setSyncRevision(syncState?.syncRevision);
    if (syncState !== undefined) {
      lastAuthRevision = Math.max(lastAuthRevision, syncState.authRevision);
    }
  }

  function snapshot(): StayKeyState {
    const state = session.getState();
    return {
      hydrated: state.hydrated,
      hasVault: state.hasVault,
      unlocked: state.unlocked,
      migrationAuthorized,
      sessionId: state.sessionId,
      lockReason,
      activeHost: undefined,
      entries: state.unlocked ? (state.payload?.entries ?? []) : [],
      settings: {
        idleLockMs: state.vault?.settings.idleLockMs ?? DEFAULT_IDLE_LOCK_MS,
        clipboardClearMs: state.vault?.settings.clipboardClearMs ?? DEFAULT_CLIPBOARD_CLEAR_MS,
        listMaskEnabled: preferences?.listMaskEnabled ?? DEFAULT_LIST_MASK_ENABLED,
        currentSiteSegmentEnabled:
          preferences?.currentSiteSegmentEnabled ?? DEFAULT_CURRENT_SITE_SEGMENT_ENABLED,
      },
      recoveryQuestion: state.vault?.recoveryQuestion,
      pinCooldownUntil: state.vault?.masterCooldownUntil,
      recoveryCooldownUntil: state.vault?.recoveryCooldownUntil,
      sync: { status: "local-only" },
      pairing: ports.pairing?.snapshot(),
      migration: pendingMigration(),
      appInfo: ports.getAppInfo(),
    };
  }

  function pendingMigration(): StayKeyState["migration"] {
    const pending = ports.migrations?.snapshot();
    return pending === undefined
      ? undefined
      : {
          status: "pending",
          migrationId: pending.migrationId,
          clientName: pending.clientName,
          receivedAt: pending.receivedAt,
        };
  }

  function broadcast(): void {
    revision += 1;
    const event: ClientEvent = {
      type: "state",
      channel: CLIENT_MESSAGE_CHANNEL,
      revision,
      state: snapshot(),
    };
    for (const listener of listeners) {
      listener(event);
    }
  }

  session.subscribe(() => {
    if (!session.getState().unlocked) {
      ports.pairing?.clearCode();
    }
    broadcast();
  });
  ports.pairing?.subscribe(broadcast);
  ports.migrations?.subscribe(broadcast);

  function reportRemoteError(error: unknown): void {
    console.error("Could not apply the remote vault update.", error);
  }

  let lastAuthRevision = 0;
  let pendingRemoteEnvelope: SyncEnvelope | undefined;

  async function applyPendingRemoteVault(): Promise<void> {
    const pending = pendingRemoteEnvelope;
    if (pending === undefined) {
      return;
    }
    if (session.getState().unlocked) {
      await session.applyRemoteVault(pending.vault);
    } else {
      await session.hydrate();
    }
    if (pendingRemoteEnvelope === pending) {
      pendingRemoteEnvelope = undefined;
    }
  }

  ports.envelopes?.subscribe((envelope, write) => {
    const authChanged = envelope.authRevision > lastAuthRevision;
    lastAuthRevision = Math.max(lastAuthRevision, envelope.authRevision);
    if (write.local) {
      return;
    }
    pendingRemoteEnvelope = envelope;
    if (authChanged) {
      // Revoke immediately, including requests already waiting in the host queue.
      migrationAuthorized = false;
      lockReason = undefined;
      void session.lock().catch(reportRemoteError);
    }
    void enqueue(() => serializeVault(applyPendingRemoteVault)).catch(reportRemoteError);
  });

  async function lockNow(reason: LockReason): Promise<void> {
    migrationAuthorized = false;
    if (session.getState().unlocked) {
      lockReason = reason;
    }
    await session.lock();
  }

  function enqueueLock<T>(action: () => Promise<T>): Promise<T> {
    // Let an in-flight vault write roll back before the queued lock clears the session.
    pendingLocks += 1;
    return enqueue(async () => {
      try {
        return await action();
      } finally {
        pendingLocks -= 1;
      }
    });
  }

  async function checkIdleNow(touch: boolean): Promise<boolean> {
    const locked = await (touch ? session.touchActivity() : session.checkIdleLock());
    if (locked) {
      migrationAuthorized = false;
      lockReason = "idle";
      broadcast();
    }
    return locked;
  }

  function isAuthorized(sessionId: string): boolean {
    const state = session.getState();
    return pendingLocks === 0 && state.unlocked && state.sessionId === sessionId;
  }

  function canManageMigration(): boolean {
    const state = session.getState();
    return state.unlocked || (!state.hasVault && migrationAuthorized);
  }

  function checkEntryFileSession(sessionId: string): Promise<boolean> {
    return enqueue(async () => {
      if (!isAuthorized(sessionId)) {
        return false;
      }
      await checkIdleNow(false);
      return isAuthorized(sessionId);
    });
  }

  async function savePayload(
    payload: VaultPayload,
    stamp: number,
    baseEntries: VaultEntry[] | undefined,
  ): Promise<boolean> {
    return (
      (await session.runUnlocked(stamp, async ({ dek, vault, payload: current }) => {
        assertCurrentEntries(current.entries, baseEntries);
        const next = await vaultService.saveVaultPayload(
          dek,
          vault,
          payload,
          () => pendingLocks === 0 && session.isCurrent(stamp),
        );
        if (!next) {
          return false;
        }
        session.applyPayload(payload, next, stamp);
        return true;
      })) ?? false
    );
  }

  async function updateVault(
    update: (
      active: { dek: CryptoKey; vault: PersistedVault },
      stillCurrent: () => boolean,
    ) => Promise<PersistedVault | undefined>,
  ): Promise<boolean> {
    const stamp = session.stamp();
    return (
      (await session.runUnlocked(stamp, async (active) => {
        const next = await update(active, () => session.isCurrent(stamp));
        if (!next) {
          return false;
        }
        session.applyVault(next, stamp);
        return true;
      })) ?? false
    );
  }

  function withAuthRevisionBump<T>(action: () => Promise<T>): Promise<T> {
    return ports.withAuthRevisionBump ? ports.withAuthRevisionBump(action) : action();
  }

  async function dispatch(request: ClientRequest): Promise<ClientResult> {
    switch (request.type) {
      case "hydrate": {
        await ensureHydrated(true);
        return undefined;
      }
      case "get-app-info":
        return ports.getAppInfo();
      case "get-last-page": {
        const { lastPage } = await ports.preferences.read();
        return lastPage !== undefined && APP_PATHS.has(lastPage) ? lastPage : undefined;
      }
      case "save-last-page": {
        if (!APP_PATHS.has(request.path)) {
          return false;
        }
        preferences = await ports.preferences.update({ lastPage: request.path });
        return true;
      }
      case "get-active-host":
      case "get-action-shortcut":
        return undefined;
      case "authorize-migration": {
        if (session.getState().hasVault) {
          throw new Error("请通过设置管理配对");
        }
        migrationAuthorized = true;
        broadcast();
        return undefined;
      }
      case "create-pairing-code": {
        await checkIdleNow(false);
        if (!canManageMigration()) {
          throw new Error(session.getState().hasVault ? "请先解锁保险库" : "请先授权迁移");
        }
        if (ports.pairing === undefined) {
          throw new Error("此客户端不支持配对码");
        }
        return ports.pairing.createCode();
      }
      case "rename-paired-client":
      case "revoke-paired-client": {
        await checkIdleNow(false);
        if (!isAuthorized(request.sessionId)) {
          throw new Error("请先解锁保险库");
        }
        if (ports.pairing === undefined) {
          throw new Error("此客户端不支持管理配对");
        }
        const changed =
          request.type === "rename-paired-client"
            ? await ports.pairing.renameClient(request.clientId, request.clientName)
            : await ports.pairing.revokeClient(request.clientId);
        if (!changed) {
          throw new Error("该客户端已不再配对。");
        }
        return undefined;
      }
      case "resolve-migration": {
        await checkIdleNow(false);
        if (!canManageMigration()) {
          throw new Error(session.getState().hasVault ? "请先解锁保险库" : "请先授权迁移");
        }
        if (ports.migrations === undefined) {
          throw new Error("此客户端不支持迁移");
        }
        if (ports.migrations.snapshot() === undefined) {
          throw new Error("没有待确认的迁移请求。");
        }
        const resolved = await ports.migrations.resolve(request.decision, canManageMigration);
        if (!resolved.ok) {
          throw new Error(
            resolved.error.code === "migration-not-found"
              ? "没有待确认的迁移请求。"
              : resolved.error.code === "not-paired"
                ? "请先解锁保险库"
                : "Desktop 尚无保险库，无法将它保留为权威来源。",
          );
        }
        if (request.decision === "adopt-extension") {
          lockReason = undefined;
          await session.lock();
        }
        await session.hydrate();
        migrationAuthorized = false;
        broadcast();
        return true;
      }
      case "open-shortcuts":
        return false;
      case "open-url": {
        const url = externalUrl(request.url);
        if (url === undefined) {
          throw new Error("只能打开 http 或 https 链接");
        }
        await ports.openExternalUrl(url);
        return undefined;
      }
      case "create-vault": {
        migrationAuthorized = false;
        await ensurePreferences();
        const stamp = session.stamp();
        const created = await ports.sessionStorage.runExclusive(async () => {
          if (await vaultService.vaultExists()) {
            throw new Error("这台电脑已有保险库，请先解锁。");
          }
          return vaultService.createVault(request.input);
        });
        lockReason = undefined;
        await session.setUnlockedSession({ ...created, payload: { entries: [] } }, stamp);
        return undefined;
      }
      case "unlock-pin":
      case "unlock-recovery": {
        lockReason = undefined;
        const stamp = session.stamp();
        const unlocked = await ports.sessionStorage.runExclusive(() =>
          request.type === "unlock-pin"
            ? vaultService.unlockWithPin(request.pin)
            : vaultService.unlockWithRecoveryAnswer(request.answer),
        );
        if (unlocked.ok) {
          const accepted = await session.setUnlockedSession(unlocked, stamp);
          return accepted ? { ok: true } : { ok: false, reason: "stale-session" };
        }
        await session.hydrate();
        return {
          ok: false,
          reason: unlocked.reason,
          remainingAttempts: unlocked.remainingAttempts,
          cooldownUntil: unlocked.cooldownUntil,
        };
      }
      case "lock":
        await lockNow("user");
        return undefined;
      case "touch-activity":
        return checkIdleNow(true);
      case "check-idle-lock":
        return checkIdleNow(false);
      case "save-entries": {
        if (!isAuthorized(request.sessionId)) {
          return false;
        }
        return savePayload({ entries: request.entries }, session.stamp(), request.baseEntries);
      }
      case "update-settings": {
        const { security, display } = partitionSettingsUpdate(request.partial);
        let applied = true;
        if (Object.keys(security).length > 0) {
          applied = await withCurrentVault(() =>
            updateVault((_, stillCurrent) =>
              vaultService.updateVaultSettings(security, stillCurrent),
            ),
          );
        }
        if (Object.keys(display).length > 0) {
          preferences = await ports.preferences.update(display);
          broadcast();
        }
        return applied;
      }
      case "reset-pin":
        return updateVault(({ dek, vault }, stillCurrent) =>
          withAuthRevisionBump(() =>
            vaultService.resetPin({ dek, vault, pin: request.pin }, stillCurrent),
          ),
        );
      case "reset-vault": {
        await checkIdleNow(false);
        if (!isAuthorized(request.sessionId)) {
          throw new Error("请先解锁保险库");
        }
        pendingRemoteEnvelope = undefined;
        ports.migrations?.cancelPending();
        migrationAuthorized = false;
        lockReason = undefined;
        await session.lock();
        await ports.vaultStorage.clear();
        await ports.clearMigrationArchives?.();
        const state = await ports.envelopes?.readState();
        if (state !== undefined) {
          lastAuthRevision = Math.max(lastAuthRevision, state.authRevision);
        }
        await session.hydrate();
        ports.pairing?.clearCode();
        broadcast();
        return true;
      }
      case "update-recovery":
        return updateVault(({ dek, vault }, stillCurrent) =>
          withAuthRevisionBump(() =>
            vaultService.updateRecoveryCredentials(
              {
                dek,
                vault,
                recoveryQuestion: request.question,
                recoveryAnswer: request.answer,
              },
              stillCurrent,
            ),
          ),
        );
      case "is-authorized":
        return isAuthorized(request.sessionId);
      case "read-entry-file": {
        const stillCurrent = () => checkEntryFileSession(request.sessionId);
        if (!(await stillCurrent())) {
          return undefined;
        }
        const file = await ports.selectEntryFileToOpen();
        if (file === undefined || !(await stillCurrent())) {
          return undefined;
        }
        const contents = await readFile(file, "utf8");
        return (await stillCurrent()) ? contents : undefined;
      }
      case "write-entry-file": {
        const stillCurrent = () => checkEntryFileSession(request.sessionId);
        if (!(await stillCurrent())) {
          return false;
        }
        const file = await ports.selectEntryFileToSave();
        if (file === undefined || !(await stillCurrent())) {
          return false;
        }
        const { sessionId, payload } = session.getState();
        if (sessionId !== request.sessionId || !payload) {
          return false;
        }
        return saveDesktopEntryFile(
          file,
          ports.userDataDir,
          serializeEntryFile(payload.entries),
          stillCurrent,
        );
      }
      case "copy-text": {
        const copied = await session.runUnlocked(session.stamp(), async ({ vault }) => {
          await ports.copySecret(request.value, vault.settings.clipboardClearMs);
          return true;
        });
        if (!copied) {
          throw new Error("会话未解锁");
        }
        return undefined;
      }
    }
  }

  function serializeVault<T>(action: () => Promise<T>): Promise<T> {
    return ports.serializeVault ? ports.serializeVault(action) : action();
  }

  function withCurrentVault<T>(action: () => Promise<T>): Promise<T> {
    return serializeVault(async () => {
      await ensureHydrated();
      await applyPendingRemoteVault();
      return action();
    });
  }

  function withHydratedVault<T>(action: () => Promise<T>): Promise<T> {
    return (async () => {
      await ensureHydrated();
      return action();
    })();
  }

  function runRequest(request: ClientRequest): Promise<ClientResult> {
    switch (request.type) {
      case "hydrate":
      case "create-vault":
      case "unlock-pin":
      case "unlock-recovery":
      case "save-entries":
      case "reset-pin":
      case "reset-vault":
      case "update-recovery":
      case "create-pairing-code":
      case "rename-paired-client":
      case "revoke-paired-client":
        return withCurrentVault(() => dispatch(request));
      case "resolve-migration":
      case "authorize-migration":
        return withHydratedVault(() => dispatch(request));
      default:
        return dispatch(request);
    }
  }

  return {
    handle(payload) {
      const parsed = requestSchema.safeParse(payload);
      if (!parsed.success) {
        return Promise.resolve({ ok: false, error: "请求格式不正确" });
      }
      const { data: request } = parsed;
      const run =
        request.type === "lock"
          ? enqueueLock
          : request.type === "read-entry-file" || request.type === "write-entry-file"
            ? enqueueEntryFile
            : enqueue;
      return run(async () => {
        try {
          const result = await runRequest(request);
          revision += 1;
          return { ok: true, state: snapshot(), result, revision };
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : "操作失败" };
        }
      });
    },
    lock(reason) {
      return enqueueLock(() => lockNow(reason));
    },
    checkIdleLock() {
      return enqueue(() => checkIdleNow(false));
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
