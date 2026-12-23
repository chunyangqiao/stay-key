import { rm } from "node:fs/promises";
import path from "node:path";

import { createSerialQueue } from "@stay-key/core";
import { SYNC_SERVICE_PORT } from "@stay-key/protocol";
import { app, clipboard, dialog, ipcMain, powerMonitor, shell } from "electron";

import { CLIENT_EVENT_CHANNEL, CLIENT_REQUEST_CHANNEL } from "@/shared/client-messages";

import { resolveAssetUrls } from "./assets";
import { writeFileAtomic } from "./atomic-file";
import { createFileClientCredentialStore } from "./client-credentials";
import { createClientHost } from "./client-host";
import { createSecretClipboard } from "./clipboard";
import { createFileEnvelopeStorage } from "./envelope-storage";
import { createIdleLockMonitor } from "./idle-lock";
import { createAppLifecycle } from "./lifecycle";
import { clearMigrationArchives, createMigrationManager } from "./migration";
import { createPairingManager } from "./pairing";
import { createPreferencesStorage } from "./preferences-storage";
import { createSafeStorageProtector } from "./safe-storage";
import { createMemorySessionStorage } from "./session-storage";
import { startSyncService } from "./sync-service";
import { createSyncedVaultStorage } from "./synced-vault-storage";
import { createTray } from "./tray";
import { createFileVaultStorage } from "./vault-storage";
import { createMainWindow } from "./window";

import type { StayKeyAppInfo } from "@stay-key/ui/client";

declare const MAIN_WINDOW_VITE_DEV_SERVER_URL: string | undefined;
declare const MAIN_WINDOW_VITE_NAME: string;

const rendererDir = path.join(__dirname, "../renderer", MAIN_WINDOW_VITE_NAME);
const IDLE_CHECK_INTERVAL_MS = 10_000;
const ENTRY_FILE_FILTERS = [{ name: "JSON", extensions: ["json"] }];

function appInfo(): StayKeyAppInfo {
  return {
    version: app.getVersion(),
    ...resolveAssetUrls({ devServerUrl: MAIN_WINDOW_VITE_DEV_SERVER_URL, rendererDir }),
    supportsCurrentSite: false,
    supportsShortcuts: false,
  };
}

async function start(): Promise<void> {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  await app.whenReady();
  const userDataDir = app.getPath("userData");
  const preferences = createPreferencesStorage(path.join(userDataDir, "preferences.json"));
  const initialPreferences = await preferences.read();
  const mainWindow = createMainWindow(path.join(__dirname, "preload.cjs"), {
    bounds: initialPreferences.windowBounds,
    onBoundsChange: (bounds) => {
      void preferences
        .update({ windowBounds: bounds })
        .catch(() => console.error("Could not save the window bounds."));
    },
  });
  const lifecycle = createAppLifecycle({
    hideWindow: () => mainWindow.hide(),
    showWindow: () => {
      mainWindow.show();
      mainWindow.focus();
    },
    setDockVisible: (visible) => {
      if (visible) {
        void app.dock?.show();
      } else {
        app.dock?.hide();
      }
    },
    quitApp: () => app.quit(),
  });

  const secretClipboard = createSecretClipboard({
    writeText: (value) => clipboard.writeText(value),
    readText: () => clipboard.readText(),
  });
  const vaultStorage = createFileVaultStorage(path.join(userDataDir, "vault.json"));
  const credentials = createFileClientCredentialStore(
    path.join(userDataDir, "paired-clients.json"),
    createSafeStorageProtector(),
  );
  const pairing = createPairingManager({ credentials });
  const serialize = createSerialQueue();
  const envelopeStorage = createFileEnvelopeStorage(
    vaultStorage,
    path.join(userDataDir, "sync-state.json"),
  );
  const syncedVaultStorage = createSyncedVaultStorage({
    storage: envelopeStorage,
    vaultStorage,
  });
  const migrations = createMigrationManager({
    storage: envelopeStorage,
    serialize,
    retainVault: (vault, migrationId) =>
      writeFileAtomic(
        path.join(userDataDir, `vault.before-migration-${migrationId}.json`),
        JSON.stringify(vault),
      ),
    discardRetainedVault: (migrationId) =>
      rm(path.join(userDataDir, `vault.before-migration-${migrationId}.json`), { force: true }),
  });
  const syncService = await startSyncService({
    storage: envelopeStorage,
    credentials,
    pairing,
    migrations,
    serialize,
    port: SYNC_SERVICE_PORT,
  }).catch((error: unknown) => {
    console.error("无法启动本地同步服务。", error);
    pairing.setServiceAvailable(false);
    return undefined;
  });
  const host = createClientHost({
    getAppInfo: appInfo,
    openExternalUrl: (url) => shell.openExternal(url),
    copySecret: (value, clearAfterMs) => secretClipboard.copy(value, clearAfterMs),
    async selectEntryFileToOpen() {
      const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
        title: "导入条目",
        properties: ["openFile"],
        filters: ENTRY_FILE_FILTERS,
      });
      return canceled ? undefined : filePaths[0];
    },
    async selectEntryFileToSave() {
      const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
        title: "导出条目",
        defaultPath: "stay-key-entries.json",
        filters: ENTRY_FILE_FILTERS,
      });
      return canceled ? undefined : filePath;
    },
    userDataDir,
    vaultStorage: syncedVaultStorage,
    sessionStorage: createMemorySessionStorage(),
    preferences,
    pairing,
    migrations,
    envelopes: envelopeStorage,
    serializeVault: serialize,
    withAuthRevisionBump: (action) => syncedVaultStorage.withAuthRevisionBump(action),
    clearMigrationArchives: () => clearMigrationArchives(userDataDir),
  });
  ipcMain.handle(CLIENT_REQUEST_CHANNEL, (_event, payload: unknown) => host.handle(payload));
  host.subscribe((event) => {
    if (!mainWindow.isDestroyed()) {
      mainWindow.webContents.send(CLIENT_EVENT_CHANNEL, event);
    }
  });

  const reportLockFailure = () => console.error("Could not clear the unlocked vault session.");
  powerMonitor.on("lock-screen", () => void host.lock("system").catch(reportLockFailure));
  powerMonitor.on("suspend", () => void host.lock("system").catch(reportLockFailure));
  const stopIdleLockMonitor = createIdleLockMonitor(
    {
      isFocused: () => mainWindow.isFocused(),
      getSystemIdleSeconds: () => powerMonitor.getSystemIdleTime(),
      touchActivity: async () => {
        await host.handle({ type: "touch-activity" });
      },
      checkIdleLock: async () => {
        await host.checkIdleLock();
      },
      reportFailure: reportLockFailure,
    },
    IDLE_CHECK_INTERVAL_MS,
  );

  mainWindow.on("close", (event) => {
    if (lifecycle.interceptClose()) {
      event.preventDefault();
    }
  });
  mainWindow.once("ready-to-show", () => lifecycle.show());

  const tray = createTray({
    show: () => lifecycle.show(),
    quit: () => lifecycle.quit(),
  });

  app.on("activate", () => lifecycle.show());
  app.on("second-instance", () => lifecycle.show());
  let quitCleanupStarted = false;
  app.on("before-quit", (event) => {
    if (quitCleanupStarted) {
      return;
    }
    quitCleanupStarted = true;
    event.preventDefault();
    lifecycle.beginQuit();
    stopIdleLockMonitor();
    tray.destroy();
    void syncService?.stop();
    void secretClipboard.clearPending().finally(() => app.quit());
  });
  // Subscribing opts out of Electron's default quit, so the tray keeps the process alive.
  app.on("window-all-closed", () => undefined);

  if (MAIN_WINDOW_VITE_DEV_SERVER_URL === undefined) {
    void mainWindow.loadFile(path.join(rendererDir, "index.html"));
  } else {
    void mainWindow.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
  }
}

void start();
