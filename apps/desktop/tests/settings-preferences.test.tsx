// @vitest-environment jsdom
import { webcrypto } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { StayKeyApp } from "@stay-key/ui";
import { clearStagedAppPath } from "@stay-key/ui/paths";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createClientHost } from "@/main/client-host";
import { createLastPagePreference } from "@/renderer/last-page";
import { createDesktopStayKeyClient } from "@/renderer/stay-key-client";

import { hostPorts, loopbackBridge, onboarding } from "./helpers";

import type { ClientHost } from "@/main/client-host";
import type { StayKeyBridge } from "@/shared/client-messages";

let userDataDir: string;
let vaultFile: string;
let preferencesFile: string;

beforeEach(async () => {
  // jsdom's crypto lacks subtle; the real host needs Node's webcrypto.
  vi.stubGlobal("crypto", webcrypto);
  userDataDir = await mkdtemp(path.join(tmpdir(), "stay-key-settings-"));
  vaultFile = path.join(userDataDir, "vault.json");
  preferencesFile = path.join(userDataDir, "preferences.json");
});

afterEach(async () => {
  cleanup();
  clearStagedAppPath();
  vi.unstubAllGlobals();
  await rm(userDataDir, { recursive: true, force: true });
});

async function mountApp(host: ClientHost) {
  const bridge = loopbackBridge(host);
  const client = createDesktopStayKeyClient(bridge);
  const lastPage = createLastPagePreference(bridge);
  // load() must resolve before render: hydrate publishes the unlocked state during mount.
  await lastPage.load();
  lastPage.restoreOnUnlock(client);
  render(<StayKeyApp client={client} onAppPathChange={lastPage.onAppPathChange} />);
  return { bridge, client, lastPage };
}

async function unlockedApp() {
  const host = createClientHost(hostPorts(userDataDir));
  await host.handle({ type: "hydrate" });
  const created = await host.handle({ type: "create-vault", input: onboarding });
  if (!created.ok) {
    throw new Error(created.error);
  }
  const mounted = await mountApp(host);
  await screen.findByRole("button", { name: "保存密码" });
  return { host, ...mounted };
}

it("列表掩码开关只改本地偏好，保险库安全设置不受影响", async () => {
  const { client } = await unlockedApp();

  fireEvent.click(screen.getByRole("button", { name: "设置" }));
  fireEvent.click(await screen.findByRole("switch", { name: "列表掩码" }));
  await waitFor(() => expect(client.getSnapshot().settings.listMaskEnabled).toBe(false));

  const vault = JSON.parse(await readFile(vaultFile, "utf8"));
  expect(vault.settings.listMaskEnabled).toBe(true);
  expect(vault.settings.idleLockMs).toBe(120_000);
  expect(JSON.parse(await readFile(preferencesFile, "utf8"))).toMatchObject({
    listMaskEnabled: false,
  });

  const restarted = createClientHost(hostPorts(userDataDir));
  await restarted.handle({ type: "hydrate" });
  expect(await restarted.handle({ type: "unlock-pin", pin: onboarding.pin })).toMatchObject({
    ok: true,
    state: { settings: { listMaskEnabled: false, idleLockMs: 120_000 } },
  });
});

it("在共享 UI 选择空闲锁定时长写入保险库而非本地偏好", async () => {
  const { client } = await unlockedApp();

  fireEvent.click(screen.getByRole("button", { name: "设置" }));
  fireEvent.click(await screen.findByRole("button", { name: /空闲自动锁定/ }));
  fireEvent.click(await screen.findByRole("radio", { name: "5 分钟" }));
  await waitFor(() => expect(client.getSnapshot().settings.idleLockMs).toBe(300_000));

  expect(JSON.parse(await readFile(vaultFile, "utf8")).settings.idleLockMs).toBe(300_000);
  expect(JSON.parse(await readFile(preferencesFile, "utf8"))).not.toHaveProperty("idleLockMs");
});

it("上次页面保存在本地，锁定后解锁与重启解锁都恢复到该页面", async () => {
  await unlockedApp();

  fireEvent.click(screen.getByRole("button", { name: "设置" }));
  expect(await screen.findByRole("heading", { name: "设置" })).toBeTruthy();
  await waitFor(async () => {
    expect(JSON.parse(await readFile(preferencesFile, "utf8")).lastPage).toBe("/settings");
  });

  fireEvent.click(screen.getByRole("button", { name: "立即锁定" }));
  expect(await screen.findByRole("heading", { name: "保险库已锁定" })).toBeTruthy();
  fireEvent.paste(screen.getByLabelText("PIN 码 第 1 位"), {
    clipboardData: { getData: () => onboarding.pin },
  });
  expect(await screen.findByRole("heading", { name: "设置" })).toBeTruthy();

  cleanup();
  const restarted = createClientHost(hostPorts(userDataDir));
  await restarted.handle({ type: "hydrate" });
  expect(await restarted.handle({ type: "unlock-pin", pin: onboarding.pin })).toMatchObject({
    ok: true,
    result: { ok: true },
  });
  await mountApp(restarted);

  expect(await screen.findByRole("heading", { name: "设置" })).toBeTruthy();
  // Drain the host queue so the fire-and-forget page save finishes before teardown.
  await restarted.handle({ type: "get-last-page" });
});

it("通过恢复答案解锁时先重设 PIN，不恢复上次访问的页面", async () => {
  const { host } = await unlockedApp();
  fireEvent.click(screen.getByRole("button", { name: "设置" }));
  fireEvent.click(await screen.findByRole("button", { name: "立即锁定" }));
  fireEvent.click(await screen.findByRole("button", { name: "忘记 PIN 码？" }));
  fireEvent.change(await screen.findByPlaceholderText("输入答案"), {
    target: { value: onboarding.recoveryAnswer },
  });
  fireEvent.click(screen.getByRole("button", { name: "验证并继续" }));
  expect(await screen.findByRole("heading", { name: "设置新的 PIN 码" })).toBeTruthy();
  await host.handle({ type: "get-last-page" });
});

it("偏好读写失败不阻塞保险库界面", async () => {
  const host = createClientHost(hostPorts(userDataDir));
  await host.handle({ type: "hydrate" });
  const created = await host.handle({ type: "create-vault", input: onboarding });
  if (!created.ok) {
    throw new Error(created.error);
  }
  const real = loopbackBridge(host);
  const failing: StayKeyBridge = {
    request: (request) =>
      request.type === "get-last-page" || request.type === "save-last-page"
        ? Promise.reject(new Error("IPC unavailable"))
        : real.request(request),
    onState: (listener) => real.onState(listener),
  };
  const client = createDesktopStayKeyClient(failing);
  const lastPage = createLastPagePreference(failing);
  await lastPage.load();
  lastPage.restoreOnUnlock(client);
  render(<StayKeyApp client={client} onAppPathChange={lastPage.onAppPathChange} />);

  expect(await screen.findByRole("button", { name: "保存密码" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "设置" }));
  expect(await screen.findByRole("heading", { name: "设置" })).toBeTruthy();
});
