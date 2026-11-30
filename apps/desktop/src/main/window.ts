import { BrowserWindow } from "electron";

import type { WindowBounds } from "./preferences-storage";

export function createMainWindow(
  preloadFile: string,
  options: { bounds?: WindowBounds; onBoundsChange?: (bounds: WindowBounds) => void } = {},
): BrowserWindow {
  const mainWindow = new BrowserWindow({
    width: 480,
    height: 800,
    minWidth: 380,
    minHeight: 600,
    ...options.bounds,
    title: "Stay Key",
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadFile,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      nodeIntegrationInWorker: false,
      allowRunningInsecureContent: false,
      spellcheck: false,
    },
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

  const reportBounds = options.onBoundsChange;
  if (reportBounds) {
    let timer: NodeJS.Timeout | undefined;
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!mainWindow.isDestroyed() && !mainWindow.isMinimized()) {
          reportBounds(mainWindow.getBounds());
        }
      }, 400);
    };
    mainWindow.on("resize", schedule);
    mainWindow.on("move", schedule);
    mainWindow.once("closed", () => clearTimeout(timer));
  }
  return mainWindow;
}
