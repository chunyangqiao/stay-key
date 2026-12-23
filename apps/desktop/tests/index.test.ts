import { afterEach, beforeEach, expect, it, vi } from "vitest";

const electron = vi.hoisted(() => ({
  app: {
    requestSingleInstanceLock: vi.fn(),
    quit: vi.fn(),
    whenReady: vi.fn(() => new Promise<void>(() => undefined)),
    on: vi.fn(),
  },
  clipboard: { writeText: vi.fn(), readText: vi.fn() },
  dialog: { showOpenDialog: vi.fn(), showSaveDialog: vi.fn() },
  ipcMain: { handle: vi.fn() },
  powerMonitor: { on: vi.fn(), getSystemIdleTime: vi.fn() },
  shell: { openExternal: vi.fn() },
  safeStorage: {
    isEncryptionAvailable: vi.fn(),
    getSelectedStorageBackend: vi.fn(),
    encryptString: vi.fn(),
    decryptString: vi.fn(),
  },
  BrowserWindow: vi.fn(),
  Menu: { buildFromTemplate: vi.fn() },
  Tray: vi.fn(),
  nativeImage: { createFromDataURL: vi.fn() },
}));

vi.mock("electron", () => electron);

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubGlobal("MAIN_WINDOW_VITE_NAME", "main_window");
  vi.stubGlobal("MAIN_WINDOW_VITE_DEV_SERVER_URL", undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it("quits a second instance before app initialization", async () => {
  electron.app.requestSingleInstanceLock.mockReturnValue(false);

  await import("@/main/index");

  expect(electron.app.requestSingleInstanceLock).toHaveBeenCalledOnce();
  expect(electron.app.quit).toHaveBeenCalledOnce();
  expect(electron.app.whenReady).not.toHaveBeenCalled();
});

it("claims the single-instance lock before app initialization", async () => {
  electron.app.requestSingleInstanceLock.mockReturnValue(true);

  await import("@/main/index");

  expect(electron.app.requestSingleInstanceLock).toHaveBeenCalledOnce();
  expect(electron.app.whenReady).toHaveBeenCalledOnce();
  expect(electron.app.quit).not.toHaveBeenCalled();
});
