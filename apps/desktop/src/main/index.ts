import path from "node:path";

import { app, ipcMain, shell } from "electron";

import { createAppLifecycle } from "./lifecycle";
import { createClientHost } from "./client-host";
import { createMainWindow } from "./window";
import { createTray } from "./tray";
import { resolveAssetUrls } from "./assets";
import { CLIENT_REQUEST_CHANNEL } from "@/shared/client-messages";

import type { StayKeyAppInfo } from "@stay-key/ui/client";

declare const MAIN_WINDOW_VITE_DEV_SERVER_URL: string | undefined;
declare const MAIN_WINDOW_VITE_NAME: string;

const rendererDir = path.join(__dirname, "../renderer", MAIN_WINDOW_VITE_NAME);

function appInfo(): StayKeyAppInfo {
  return {
    version: app.getVersion(),
    ...resolveAssetUrls({ devServerUrl: MAIN_WINDOW_VITE_DEV_SERVER_URL, rendererDir }),
  };
}

async function start(): Promise<void> {
  await app.whenReady();
  const mainWindow = createMainWindow(path.join(__dirname, "preload.cjs"));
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

  const host = createClientHost({
    getAppInfo: appInfo,
    openExternalUrl: (url) => shell.openExternal(url),
  });
  ipcMain.handle(CLIENT_REQUEST_CHANNEL, (_event, payload: unknown) => host.handle(payload));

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
  app.on("before-quit", () => {
    lifecycle.beginQuit();
    tray.destroy();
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
