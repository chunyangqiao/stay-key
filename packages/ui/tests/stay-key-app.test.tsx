import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ThemeProvider } from "next-themes";
import { MemoryRouter } from "react-router";
import { afterEach, expect, it, vi } from "vitest";

import { getErrorMessage } from "../src/error-message";
import { clearStagedAppPath, panelPaths, sessionRegion, stageAppPath } from "../src/paths";
import { PanelRoutes } from "../src/routes";
import { StayKeyProvider } from "../src/state";
import { StayKeyApp } from "../src/stay-key-app";

import type { StayKeyClient, StayKeyState } from "../src/client";

function fakeClient(
  initial: Partial<StayKeyState> = {},
): StayKeyClient & { updateState(patch: Partial<StayKeyState>): void } {
  let state: StayKeyState = {
    hydrated: true,
    hasVault: true,
    unlocked: false,
    migrationAuthorized: false,
    sessionId: initial.unlocked ? "session-1" : undefined,
    lockReason: undefined,
    activeHost: undefined,
    entries: [],
    settings: {
      idleLockMs: 120_000,
      clipboardClearMs: 30_000,
      listMaskEnabled: true,
      currentSiteSegmentEnabled: true,
    },
    recoveryQuestion: "First pet",
    pinCooldownUntil: undefined,
    recoveryCooldownUntil: undefined,
    sync: { status: "local-only" },
    appInfo: {
      version: "0.2.0",
      brandIconUrl: "/icon128.png",
      smallIconUrl: "/icon48.png",
      supportsCurrentSite: true,
      supportsShortcuts: true,
    },
    ...initial,
  };
  let sessionNumber = initial.unlocked ? 1 : 0;
  const nextSessionId = () => `session-${String(++sessionNumber)}`;
  const listeners = new Set<() => void>();
  const update = (patch: Partial<StayKeyState>) => {
    state = { ...state, ...patch };
    for (const listener of listeners) {
      listener();
    }
  };
  return {
    getSnapshot: () => state,
    updateState: update,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    hydrate: vi.fn(async () => undefined),
    createVault: vi.fn(async () =>
      update({
        hasVault: true,
        unlocked: true,
        migrationAuthorized: false,
        sessionId: nextSessionId(),
        lockReason: undefined,
      }),
    ),
    unlockWithPin: vi.fn<StayKeyClient["unlockWithPin"]>(async (pin) => {
      if (pin !== "123456") {
        return { ok: false, reason: "wrong-secret" };
      }
      update({ unlocked: true, sessionId: nextSessionId(), lockReason: undefined });
      return { ok: true };
    }),
    unlockWithRecoveryAnswer: vi.fn<StayKeyClient["unlockWithRecoveryAnswer"]>(async () => {
      update({ unlocked: true, sessionId: nextSessionId(), lockReason: undefined });
      return { ok: true };
    }),
    lock: vi.fn(async () =>
      update({
        unlocked: false,
        migrationAuthorized: false,
        sessionId: undefined,
        entries: [],
        lockReason: "user",
      }),
    ),
    touchActivity: vi.fn(async () => true),
    checkIdleLock: vi.fn(async () => false),
    watchActivity: vi.fn(() => () => undefined),
    saveEntries: vi.fn(async (entries, sessionId) => {
      if (sessionId !== state.sessionId) {
        return false;
      }
      update({ entries });
      return true;
    }),
    updateSettings: vi.fn(async (partial) => {
      update({ settings: { ...state.settings, ...partial } });
      return true;
    }),
    resetPin: vi.fn(async () => true),
    resetVault: vi.fn<NonNullable<StayKeyClient["resetVault"]>>(async () => {
      update({
        hasVault: false,
        unlocked: false,
        migrationAuthorized: false,
        sessionId: undefined,
        entries: [],
      });
      return true;
    }),
    updateRecoveryCredentials: vi.fn(async () => true),
    authorizeMigration: vi.fn(async () => update({ migrationAuthorized: true })),
    pairDesktop: vi.fn<NonNullable<StayKeyClient["pairDesktop"]>>(async (code) => {
      if (code.replace(/[\s-]/g, "").toUpperCase() !== "ABCD2345") {
        return { ok: false, error: "invalid-code" };
      }
      update({ sync: { status: "connected" } });
      return { ok: true };
    }),
    resolveMigration: vi.fn(async () => true),
    refreshSync: vi.fn(async () => undefined),
    refreshMigration: vi.fn(async () => undefined),
    retryMigration: vi.fn(async () => undefined),
    isAuthorized: vi.fn(async (sessionId) => state.unlocked && state.sessionId === sessionId),
    copyText: vi.fn(async () => undefined),
    getActiveHost: vi.fn(async () => undefined),
    readEntryFile: vi.fn(async () => "{}"),
    writeEntryFile: vi.fn(async () => true),
    getAppInfo: vi.fn(async () => state.appInfo),
    getActionShortcut: vi.fn(async () => undefined),
    openShortcutsPage: vi.fn(async () => true),
    openExternalUrl: vi.fn(async () => undefined),
  };
}

afterEach(() => {
  cleanup();
  clearStagedAppPath();
  vi.unstubAllGlobals();
});

it("defaults cached migration routing to the connection wizard", () => {
  expect(sessionRegion("unpaired", true, false)).toBe("connect");
  expect(sessionRegion("unpaired", true, false, true)).toBe("locked");
});

it("uses the default error message for unknown and empty errors", () => {
  expect(getErrorMessage(undefined)).toBe("出了点问题，请重试。");
  expect(getErrorMessage(new Error(""))).toBe("出了点问题，请重试。");
  expect(getErrorMessage("unknown", "fallback")).toBe("fallback");
});

it("unlocks and clears protected navigation history when locked", async () => {
  const client = fakeClient();
  render(<StayKeyApp client={client} />);

  expect(await screen.findByRole("heading", { name: "保险库已锁定" })).toBeTruthy();
  fireEvent.paste(screen.getByLabelText("PIN 码 第 1 位"), {
    clipboardData: { getData: () => "123456" },
  });
  expect(await screen.findByRole("button", { name: "设置" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "设置" }));
  expect(await screen.findByRole("heading", { name: "设置" })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "立即锁定" }));
  expect(await screen.findByRole("heading", { name: "保险库已锁定" })).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole("heading", { name: "设置" })).toBeNull());

  fireEvent.paste(screen.getByLabelText("PIN 码 第 1 位"), {
    clipboardData: { getData: () => "123456" },
  });
  expect(await screen.findByRole("button", { name: "设置" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "设置" })).toBeNull();
});

it("discards the previous session's navigation when a new session arrives in the same render", async () => {
  const client = fakeClient({ unlocked: true });
  stageAppPath(panelPaths.settings);
  render(<StayKeyApp client={client} />);

  expect(await screen.findByRole("heading", { name: "设置" })).toBeTruthy();

  act(() => {
    void client.lock();
    void client.unlockWithPin("123456");
  });

  expect(await screen.findByRole("button", { name: "保存密码" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "设置" })).toBeNull();
});

it("completes onboarding through the injected client", async () => {
  const client = fakeClient({ hasVault: false });
  render(<StayKeyApp client={client} />);

  fireEvent.click(await screen.findByRole("button", { name: "开始设置" }));
  fireEvent.paste(screen.getByLabelText("PIN 码 第 1 位"), {
    clipboardData: { getData: () => "123456" },
  });
  fireEvent.click(screen.getByRole("button", { name: "下一步" }));
  fireEvent.change(await screen.findByLabelText("提示问题"), {
    target: { value: "First pet" },
  });
  fireEvent.change(screen.getByLabelText("答案"), { target: { value: "Mochi the cat" } });
  fireEvent.click(screen.getByRole("checkbox", { name: "我已了解风险" }));
  fireEvent.click(screen.getByRole("button", { name: "完成设置" }));

  expect(await screen.findByRole("button", { name: "保存密码" })).toBeTruthy();
  expect(client.createVault).toHaveBeenCalledWith({
    pin: "123456",
    recoveryQuestion: "First pet",
    recoveryAnswer: "Mochi the cat",
  });
});

it("requires explicit migration authorization before an empty Desktop can pair", async () => {
  const client = fakeClient({
    hasVault: false,
    pairing: { serviceAvailable: true, credentialStorageAvailable: true, clients: [] },
  });
  client.createPairingCode = vi.fn<NonNullable<StayKeyClient["createPairingCode"]>>(async () => ({
    ok: true,
    code: { value: "ABCD2345", expiresAt: Date.now() + 60_000 },
  }));

  render(
    <StayKeyProvider client={client}>
      <MemoryRouter initialEntries={[panelPaths.settingsPairing]}>
        <PanelRoutes />
      </MemoryRouter>
    </StayKeyProvider>,
  );

  expect(screen.getByRole("heading", { name: "Stay Key" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "已连接的设备" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "授权 Extension 迁移" }));

  expect(await screen.findByRole("heading", { name: "已连接的设备" })).toBeTruthy();
  expect(client.authorizeMigration).toHaveBeenCalledOnce();
});

it("routes an unpaired synced client to the Desktop connection wizard", async () => {
  const client = fakeClient({ hasVault: false, sync: { status: "unpaired" } });
  render(<StayKeyApp client={client} />);

  expect(await screen.findByRole("heading", { name: "连接 Desktop" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "开始设置" })).toBeNull();
});

it("keeps a migrated cache readable and shows its timestamp while unpaired", async () => {
  const client = fakeClient({
    hasVault: true,
    unlocked: false,
    sync: { status: "unpaired", readOnly: true, cachedAt: 1_700_000_000_000 },
    migration: { status: "completed", source: "desktop" },
  });
  render(<StayKeyApp client={client} />);

  expect(await screen.findByRole("heading", { name: "保险库已锁定" })).toBeTruthy();
  expect(screen.getByText(/未配对 Desktop/)).toBeTruthy();
  expect(screen.getByText(/只读/)).toBeTruthy();
  expect(screen.getByText(/最近缓存/)).toBeTruthy();
});

it("disables re-pairing while a migrated cache is disconnected", async () => {
  const client = fakeClient({
    hasVault: true,
    unlocked: true,
    sync: { status: "disconnected", readOnly: true, cachedAt: 1_700_000_000_000 },
    migration: { status: "completed", source: "desktop" },
  });
  render(<StayKeyApp client={client} />);

  fireEvent.click(await screen.findByRole("button", { name: "设置" }));
  fireEvent.click(await screen.findByRole("button", { name: /迁移到 Desktop/ }));

  expect(await screen.findByRole("heading", { name: "重新连接 Desktop" })).toBeTruthy();
  expect(screen.getByLabelText("配对码").hasAttribute("disabled")).toBe(true);
  expect(screen.getByRole("button", { name: "连接 Desktop" }).hasAttribute("disabled")).toBe(true);
  expect(client.pairDesktop).not.toHaveBeenCalled();
});

it("pairs with Desktop through the injected client and shows success", async () => {
  const client = fakeClient({ hasVault: false, sync: { status: "unpaired" } });
  render(<StayKeyApp client={client} />);

  fireEvent.change(await screen.findByLabelText("配对码"), {
    target: { value: "abcd-2345" },
  });
  fireEvent.click(screen.getByRole("button", { name: "连接 Desktop" }));

  await waitFor(() => expect(client.pairDesktop).toHaveBeenCalledWith("abcd-2345"));
  expect(await screen.findByText(/配对成功/)).toBeTruthy();
  expect(screen.getByRole("heading", { name: "已连接 Desktop" })).toBeTruthy();
});

it("shows the background connection status when a paired client disconnects", async () => {
  const client = fakeClient({ hasVault: false, sync: { status: "disconnected" } });
  render(<StayKeyApp client={client} />);

  expect(await screen.findByRole("heading", { name: "与 Desktop 的连接已断开" })).toBeTruthy();
  expect(screen.getByText(/自动重连/)).toBeTruthy();
});

it("shows an explicit pairing error and keeps the wizard available", async () => {
  const client = fakeClient({ hasVault: false, sync: { status: "unpaired" } });
  render(<StayKeyApp client={client} />);

  fireEvent.change(await screen.findByLabelText("配对码"), {
    target: { value: "ABCD9999" },
  });
  fireEvent.click(screen.getByRole("button", { name: "连接 Desktop" }));

  expect(await screen.findByText("配对码不正确，请检查后重试。")).toBeTruthy();
  expect(screen.getByLabelText("配对码")).toBeTruthy();
});

it("saves an entry through the injected client", async () => {
  const client = fakeClient({ unlocked: true });
  render(<StayKeyApp client={client} />);

  fireEvent.click(await screen.findByRole("button", { name: "保存密码" }));
  fireEvent.change(screen.getByLabelText("网站"), { target: { value: "example.com" } });
  fireEvent.change(screen.getByLabelText("账号"), { target: { value: "alice" } });
  fireEvent.change(screen.getByLabelText("密码"), { target: { value: "secret" } });
  fireEvent.click(screen.getByRole("button", { name: "保存" }));

  expect(await screen.findByText("example.com")).toBeTruthy();
  expect(client.saveEntries).toHaveBeenCalledWith(
    [expect.objectContaining({ host: "example.com", username: "alice", password: "secret" })],
    expect.any(String),
    [],
  );
});

it("does not claim a current browser site on Desktop", async () => {
  const client = fakeClient({ unlocked: true });
  client.updateState({
    appInfo: {
      ...client.getSnapshot().appInfo,
      supportsCurrentSite: false,
      supportsShortcuts: false,
    },
  });
  render(<StayKeyApp client={client} />);

  fireEvent.click(await screen.findByRole("button", { name: "保存密码" }));

  expect(await screen.findByRole("heading", { name: "保存账号？" })).toBeTruthy();
  expect(client.getActiveHost).not.toHaveBeenCalled();
});

it("redirects Desktop away from the Chrome shortcut route", async () => {
  const client = fakeClient({ unlocked: true });
  client.updateState({
    appInfo: {
      ...client.getSnapshot().appInfo,
      supportsCurrentSite: false,
      supportsShortcuts: false,
    },
  });
  stageAppPath(panelPaths.settingsShortcuts);
  render(<StayKeyApp client={client} />);

  expect(await screen.findByRole("heading", { name: "设置" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "快捷操作" })).toBeNull();
});

it("allows returning to the system theme", async () => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: false,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
  const client = fakeClient({ unlocked: true });
  render(
    <ThemeProvider
      attribute="data-theme"
      defaultTheme="system"
      enableSystem
      storageKey="stay-key-test-theme"
    >
      <StayKeyApp client={client} />
    </ThemeProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "设置" }));
  const systemTheme = await screen.findByRole("button", { name: "跟随系统" });
  expect(systemTheme.getAttribute("aria-pressed")).toBe("true");

  fireEvent.click(screen.getByRole("button", { name: "深色" }));
  fireEvent.click(systemTheme);

  await waitFor(() => expect(systemTheme.getAttribute("aria-pressed")).toBe("true"));
});

it("renders the brand header icon from the injected app info", async () => {
  const client = fakeClient({
    unlocked: true,
    appInfo: {
      version: "0.2.0",
      brandIconUrl: "chrome-extension://brand/icon128.png",
      smallIconUrl: "chrome-extension://brand/icon48.png",
      supportsCurrentSite: true,
      supportsShortcuts: true,
    },
  });
  const { container } = render(<StayKeyApp client={client} />);

  expect(await screen.findByRole("button", { name: "保存密码" })).toBeTruthy();
  expect(container.querySelector("header img")?.getAttribute("src")).toBe(
    "chrome-extension://brand/icon48.png",
  );
});

it("routes recovery unlock to PIN reset instead of home", async () => {
  const client = fakeClient();
  render(<StayKeyApp client={client} />);

  fireEvent.click(await screen.findByRole("button", { name: "忘记 PIN 码？" }));
  fireEvent.change(screen.getByPlaceholderText("输入答案"), {
    target: { value: "Mochi the cat" },
  });
  fireEvent.click(screen.getByRole("button", { name: "验证并继续" }));

  expect(await screen.findByRole("heading", { name: "设置新的 PIN 码" })).toBeTruthy();
});

it("shows an explicit upgrade message when the sync protocol is incompatible", async () => {
  const client = fakeClient({
    unlocked: true,
    sync: { status: "disconnected", readOnly: true, incompatible: true },
  });
  render(<StayKeyApp client={client} />);

  expect(await screen.findByText(/同步协议不兼容，请升级 Desktop 与扩展/)).toBeTruthy();
});

it("requires explicit confirmation before resetting the vault", async () => {
  const client = fakeClient({ unlocked: true });
  render(<StayKeyApp client={client} />);

  fireEvent.click(await screen.findByRole("button", { name: "设置" }));
  fireEvent.click(await screen.findByRole("button", { name: /重置保险库/ }));
  expect(await screen.findByRole("heading", { name: "重置保险库", level: 1 })).toBeTruthy();

  const reset = screen.getByRole("button", { name: "重置保险库" });
  expect(reset.hasAttribute("disabled")).toBe(true);
  expect(client.resetVault).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("checkbox", { name: /我已了解风险/ }));
  expect(reset.hasAttribute("disabled")).toBe(false);
  fireEvent.click(reset);

  expect(await screen.findByRole("button", { name: "开始设置" })).toBeTruthy();
  expect(client.resetVault).toHaveBeenCalledWith("session-1");
});

it("reports app navigation to the host while unlocked and stays silent when locked", async () => {
  const client = fakeClient();
  const onAppPathChange = vi.fn();
  render(<StayKeyApp client={client} onAppPathChange={onAppPathChange} />);

  expect(await screen.findByRole("heading", { name: "保险库已锁定" })).toBeTruthy();
  expect(onAppPathChange).not.toHaveBeenCalled();

  fireEvent.paste(screen.getByLabelText("PIN 码 第 1 位"), {
    clipboardData: { getData: () => "123456" },
  });
  expect(await screen.findByRole("button", { name: "设置" })).toBeTruthy();
  await waitFor(() => expect(onAppPathChange).toHaveBeenCalledWith("/"));

  fireEvent.click(screen.getByRole("button", { name: "设置" }));
  expect(await screen.findByRole("heading", { name: "设置" })).toBeTruthy();
  await waitFor(() => expect(onAppPathChange).toHaveBeenCalledWith("/settings"));

  onAppPathChange.mockClear();
  fireEvent.click(screen.getByRole("button", { name: "立即锁定" }));
  expect(await screen.findByRole("heading", { name: "保险库已锁定" })).toBeTruthy();
  expect(onAppPathChange).not.toHaveBeenCalled();
});

it("opens the legacy vault migration path from settings", async () => {
  const client = fakeClient({ unlocked: true, migration: { status: "required" } });
  render(<StayKeyApp client={client} />);

  fireEvent.click(await screen.findByRole("button", { name: "设置" }));
  fireEvent.click(await screen.findByRole("button", { name: /迁移到 Desktop/ }));

  expect(await screen.findByRole("heading", { name: "迁移现有保险库" })).toBeTruthy();
  expect(screen.getByLabelText("配对码")).toBeTruthy();
  expect(screen.getByText(/迁移完成前，本机保险库不会被删除/)).toBeTruthy();
});

it("waits for Desktop confirmation and polls the migration status", async () => {
  const client = fakeClient({
    unlocked: true,
    migration: { status: "pending", migrationId: "m-1" },
  });
  render(<StayKeyApp client={client} />);

  fireEvent.click(await screen.findByRole("button", { name: "设置" }));
  fireEvent.click(await screen.findByRole("button", { name: /迁移到 Desktop/ }));

  expect(await screen.findByRole("heading", { name: "等待 Desktop 确认" })).toBeTruthy();
  await waitFor(() => expect(client.refreshMigration).toHaveBeenCalled());
  expect(screen.getByRole("button", { name: "重新检查" })).toBeTruthy();
});

it("reports a failed migration and retries without losing the local vault", async () => {
  const client = fakeClient({
    unlocked: true,
    migration: { status: "failed", reason: "unavailable" },
  });
  render(<StayKeyApp client={client} />);

  fireEvent.click(await screen.findByRole("button", { name: "设置" }));
  fireEvent.click(await screen.findByRole("button", { name: /迁移到 Desktop/ }));

  expect(await screen.findByRole("heading", { name: "迁移未完成" })).toBeTruthy();
  expect(screen.getByText(/本机保险库未改动/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "重新发起迁移" }));
  await waitFor(() => expect(client.retryMigration).toHaveBeenCalledTimes(1));
});

it("lets Desktop choose the authoritative source for a pending migration", async () => {
  const client = fakeClient({
    unlocked: true,
    pairing: {
      serviceAvailable: true,
      credentialStorageAvailable: true,
      clients: [
        {
          clientId: "client-1",
          clientName: "工作资料",
          pairedAt: 1_000,
          connected: true,
          syncStatus: "pending",
        },
      ],
    },
    migration: { status: "pending", migrationId: "m-1", clientName: "工作资料" },
  });
  render(<StayKeyApp client={client} />);

  fireEvent.click(await screen.findByRole("button", { name: "设置" }));
  fireEvent.click(await screen.findByRole("button", { name: /已连接的设备/ }));

  expect(await screen.findByText(/请求迁移保险库/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "使用扩展保险库" })).toBeTruthy();
  expect(screen.getByText(/未选中的加密副本会保留用于回退/)).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "保留 Desktop 保险库" }));
  await waitFor(() => expect(client.resolveMigration).toHaveBeenCalledWith("keep-desktop"));
});

it("shows a persistent read-only banner with cache time and refresh while Desktop is offline", async () => {
  const client = fakeClient({
    unlocked: true,
    entries: [
      {
        id: "entry-1",
        host: "example.com",
        username: "alice",
        password: "secret",
        tags: [],
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    sync: { status: "disconnected", readOnly: true, cachedAt: 1_700_000_000_000 },
  });
  render(<StayKeyApp client={client} />);

  expect(await screen.findByText(/只读/)).toBeTruthy();
  expect(screen.getByText(/最近缓存/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "保存密码" }).hasAttribute("disabled")).toBe(true);

  fireEvent.click(screen.getByRole("button", { name: "刷新" }));
  await waitFor(() => expect(client.refreshSync).toHaveBeenCalledTimes(1));
});

it("shows a sync conflict notice with a refresh action while connected", async () => {
  const client = fakeClient({
    unlocked: true,
    sync: {
      status: "connected",
      conflict: { expectedSyncRevision: 1, currentSyncRevision: 2 },
    },
  });
  render(<StayKeyApp client={client} />);

  expect(await screen.findByText(/保险库已在其他客户端更新/)).toBeTruthy();
  expect(screen.getByText(/请刷新后重试/)).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "刷新" }));
  await waitFor(() => expect(client.refreshSync).toHaveBeenCalledTimes(1));
});

it("labels the entry submit action as a retry while a sync conflict is unresolved", async () => {
  const client = fakeClient({
    unlocked: true,
    sync: {
      status: "connected",
      conflict: { expectedSyncRevision: 1, currentSyncRevision: 2 },
    },
  });
  render(<StayKeyApp client={client} />);

  fireEvent.click(await screen.findByRole("button", { name: "保存密码" }));
  fireEvent.change(screen.getByLabelText("网站"), { target: { value: "example.com" } });
  fireEvent.change(screen.getByLabelText("账号"), { target: { value: "alice" } });
  fireEvent.change(screen.getByLabelText("密码"), { target: { value: "secret" } });

  fireEvent.click(screen.getByRole("button", { name: "重试" }));

  expect(await screen.findByText("example.com")).toBeTruthy();
  expect(client.saveEntries).toHaveBeenCalledWith(
    [expect.objectContaining({ host: "example.com", username: "alice", password: "secret" })],
    expect.any(String),
    [],
  );
});

it("refuses to save an edit whose entry another client deleted", async () => {
  const client = fakeClient({
    unlocked: true,
    entries: [
      {
        id: "entry-1",
        host: "example.com",
        username: "alice",
        password: "secret",
        tags: [],
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    sync: { status: "connected" },
  });
  render(<StayKeyApp client={client} />);

  fireEvent.click(await screen.findByRole("button", { name: /example\.com/ }));
  fireEvent.click(screen.getByRole("button", { name: "编辑" }));
  fireEvent.change(screen.getByLabelText("密码"), { target: { value: "new-secret" } });

  await client.saveEntries([], "session-1");
  vi.mocked(client.saveEntries).mockClear();

  fireEvent.click(screen.getByRole("button", { name: "保存" }));

  expect(await screen.findByText(/已在其他客户端删除/)).toBeTruthy();
  expect(client.saveEntries).not.toHaveBeenCalled();
});

it("refuses to save an editor opened before a remote entry update", async () => {
  const original = {
    id: "entry-1",
    host: "example.com",
    username: "alice",
    password: "secret",
    tags: [],
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const client = fakeClient({
    unlocked: true,
    entries: [original],
    sync: { status: "connected" },
  });
  render(<StayKeyApp client={client} />);

  fireEvent.click(await screen.findByRole("button", { name: /example\.com/ }));
  fireEvent.click(screen.getByRole("button", { name: "编辑" }));
  fireEvent.change(screen.getByLabelText("密码"), { target: { value: "new-secret" } });
  await client.saveEntries(
    [{ ...original, password: "remote-secret", updatedAt: "2026-01-02T00:00:00.000Z" }],
    "session-1",
  );
  vi.mocked(client.saveEntries).mockClear();
  vi.mocked(client.saveEntries).mockImplementation(async () => {
    throw new Error("保险库条目已更新");
  });

  fireEvent.click(screen.getByRole("button", { name: "保存" }));

  expect(await screen.findByText("保险库条目已更新")).toBeTruthy();
  expect(client.saveEntries).toHaveBeenCalledWith(expect.any(Array), "session-1", [
    expect.objectContaining({ password: "secret" }),
  ]);
});

it("opens the Chrome shortcut settings route", async () => {
  const client = fakeClient({ unlocked: true });
  render(<StayKeyApp client={client} />);

  fireEvent.click(await screen.findByRole("button", { name: "设置" }));
  fireEvent.click(await screen.findByRole("button", { name: /快捷操作/ }));

  expect(await screen.findByRole("heading", { name: "快捷操作" })).toBeTruthy();
  expect(await screen.findByText("未设置")).toBeTruthy();
});

it("keeps the other-site filter when the local current-site preference is off", async () => {
  const client = fakeClient({
    unlocked: true,
    activeHost: "example.com",
    settings: {
      idleLockMs: 120_000,
      clipboardClearMs: 30_000,
      listMaskEnabled: true,
      currentSiteSegmentEnabled: false,
    },
  });
  render(<StayKeyApp client={client} />);

  expect(await screen.findByRole("radio", { name: /全部/ })).toBeTruthy();
  expect(screen.queryByRole("radio", { name: /当前站/ })).toBeNull();
  expect(screen.getByRole("radio", { name: /其他/ })).toBeTruthy();
});

it("hides current-site filters when no active host is available", async () => {
  const client = fakeClient({
    unlocked: true,
    activeHost: undefined,
    appInfo: {
      version: "0.2.0",
      brandIconUrl: "/icon128.png",
      smallIconUrl: "/icon48.png",
      supportsCurrentSite: false,
      supportsShortcuts: false,
    },
  });
  render(<StayKeyApp client={client} />);

  expect(await screen.findByRole("radio", { name: /全部/ })).toBeTruthy();
  expect(screen.queryByRole("radio", { name: /当前站/ })).toBeNull();
  expect(screen.queryByRole("radio", { name: /其他/ })).toBeNull();
});

it("keeps the offline status visible alongside a conflict notice", async () => {
  const client = fakeClient({
    unlocked: true,
    sync: {
      status: "disconnected",
      readOnly: true,
      conflict: { expectedSyncRevision: 1, currentSyncRevision: 2 },
    },
  });
  render(<StayKeyApp client={client} />);

  expect(await screen.findByText(/Desktop 离线/)).toBeTruthy();
  expect(screen.getByText(/保险库已在其他客户端更新/)).toBeTruthy();
  expect(screen.queryByText(/已刷新最新数据/)).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "刷新" }));
  await waitFor(() => expect(client.refreshSync).toHaveBeenCalledTimes(1));
});

it("keeps the connection banner visible while the vault is locked", async () => {
  const client = fakeClient({
    unlocked: false,
    sync: { status: "disconnected", readOnly: true, cachedAt: 1_700_000_000_000 },
  });
  render(<StayKeyApp client={client} />);

  expect(await screen.findByRole("heading", { name: "保险库已锁定" })).toBeTruthy();
  expect(screen.getByText(/只读/)).toBeTruthy();
});

it("does not show a read-only banner while connected", async () => {
  const client = fakeClient({ unlocked: true, sync: { status: "connected", readOnly: false } });
  render(<StayKeyApp client={client} />);

  expect(await screen.findByRole("button", { name: "保存密码" })).toBeTruthy();
  expect(screen.queryByText(/只读/)).toBeNull();
  expect(screen.getByRole("button", { name: "保存密码" }).hasAttribute("disabled")).toBe(false);
});

it("keeps showing the connection state and cache time while connected", async () => {
  const client = fakeClient({
    unlocked: true,
    sync: { status: "connected", readOnly: false, cachedAt: 1_700_000_000_000 },
  });
  render(<StayKeyApp client={client} />);

  expect(await screen.findByText(/已连接 Desktop/)).toBeTruthy();
  expect(screen.getByText(/最近缓存/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "刷新" })).toBeNull();
});

it("disables entry editing and data import while read-only", async () => {
  const client = fakeClient({
    unlocked: true,
    entries: [
      {
        id: "entry-1",
        host: "example.com",
        username: "alice",
        password: "secret",
        tags: [],
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    sync: { status: "disconnected", readOnly: true, cachedAt: 1_700_000_000_000 },
  });
  render(<StayKeyApp client={client} />);

  fireEvent.click(await screen.findByRole("button", { name: /example\.com/ }));
  expect(screen.getByRole("button", { name: "编辑" }).hasAttribute("disabled")).toBe(true);
  expect(screen.getByRole("button", { name: "复制密码" }).hasAttribute("disabled")).toBe(false);

  fireEvent.click(screen.getByRole("button", { name: "设置" }));
  expect((await screen.findByRole("button", { name: "导入条目" })).hasAttribute("disabled")).toBe(
    true,
  );
  expect(screen.getByRole("button", { name: "导出条目" }).hasAttribute("disabled")).toBe(false);
  expect(screen.getByRole("switch", { name: "列表掩码" }).getAttribute("aria-disabled")).not.toBe(
    "true",
  );
});

it("disables an open editor when the connection becomes read-only", async () => {
  const client = fakeClient({
    unlocked: true,
    entries: [
      {
        id: "entry-1",
        host: "example.com",
        username: "alice",
        password: "secret",
        tags: [],
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    sync: { status: "connected", readOnly: false },
  });
  render(<StayKeyApp client={client} />);

  fireEvent.click(await screen.findByRole("button", { name: /example\.com/ }));
  fireEvent.click(screen.getByRole("button", { name: "编辑" }));
  act(() => client.updateState({ sync: { status: "disconnected", readOnly: true } }));

  expect(screen.getByRole("button", { name: "保存" }).hasAttribute("disabled")).toBe(true);
  expect(screen.getByRole("button", { name: "删除" }).hasAttribute("disabled")).toBe(true);
});

it("retries a conflicted editor against the refreshed entries", async () => {
  const original = {
    id: "entry-1",
    host: "example.com",
    username: "alice",
    password: "secret",
    tags: [],
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const client = fakeClient({
    unlocked: true,
    entries: [original],
    sync: {
      status: "connected",
      conflict: { expectedSyncRevision: 1, currentSyncRevision: 2 },
    },
  });
  render(<StayKeyApp client={client} />);

  fireEvent.click(await screen.findByRole("button", { name: /example\.com/ }));
  fireEvent.click(screen.getByRole("button", { name: "编辑" }));
  fireEvent.change(screen.getByLabelText("密码"), { target: { value: "new-secret" } });
  const refreshed = {
    ...original,
    password: "remote-secret",
    updatedAt: "2026-01-02T00:00:00.000Z",
  };
  await client.saveEntries([refreshed], "session-1");
  vi.mocked(client.saveEntries).mockClear();

  fireEvent.click(screen.getByRole("button", { name: "重试" }));

  await waitFor(() =>
    expect(client.saveEntries).toHaveBeenCalledWith(expect.any(Array), "session-1", [
      expect.objectContaining({ password: "remote-secret" }),
    ]),
  );
});

it("retries a conflicted delete against the refreshed entries", async () => {
  const original = {
    id: "entry-1",
    host: "example.com",
    username: "alice",
    password: "secret",
    tags: [],
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const client = fakeClient({
    unlocked: true,
    entries: [original],
    sync: {
      status: "connected",
      conflict: { expectedSyncRevision: 1, currentSyncRevision: 2 },
    },
  });
  render(<StayKeyApp client={client} />);

  fireEvent.click(await screen.findByRole("button", { name: /example\.com/ }));
  fireEvent.click(screen.getByRole("button", { name: "编辑" }));
  const refreshed = {
    ...original,
    password: "remote-secret",
    updatedAt: "2026-01-02T00:00:00.000Z",
  };
  await client.saveEntries([refreshed], "session-1");
  vi.mocked(client.saveEntries).mockClear();

  fireEvent.click(screen.getByRole("button", { name: "删除" }));

  await waitFor(() =>
    expect(client.saveEntries).toHaveBeenCalledWith([], "session-1", [refreshed]),
  );
});

it("disables idle-lock options while read-only", async () => {
  const client = fakeClient({
    unlocked: true,
    sync: { status: "disconnected", readOnly: true, cachedAt: 1_700_000_000_000 },
  });
  render(<StayKeyApp client={client} />);

  fireEvent.click(await screen.findByRole("button", { name: "设置" }));
  fireEvent.click(await screen.findByRole("button", { name: /空闲自动锁定/ }));
  const options = await screen.findAllByRole("radio", { name: /分钟/ });
  expect(options[0].hasAttribute("disabled")).toBe(true);
});

it("disables recovery question changes while read-only", async () => {
  const client = fakeClient({
    unlocked: true,
    sync: { status: "disconnected", readOnly: true, cachedAt: 1_700_000_000_000 },
  });
  render(<StayKeyApp client={client} />);

  fireEvent.click(await screen.findByRole("button", { name: "设置" }));
  fireEvent.click(await screen.findByRole("button", { name: /安全提示问题/ }));
  fireEvent.change(await screen.findByLabelText("新提示问题"), {
    target: { value: "New question" },
  });
  fireEvent.change(screen.getByLabelText("新答案"), { target: { value: "long-enough-answer" } });
  fireEvent.click(screen.getByRole("checkbox", { name: /我已了解风险/ }));
  expect(screen.getByRole("button", { name: "保存" }).hasAttribute("disabled")).toBe(true);
});
