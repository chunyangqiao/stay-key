// @vitest-environment jsdom
import { webcrypto } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { StayKeyApp } from "@stay-key/ui";
import { createClientHost } from "@/main/client-host";
import { createPreferencesStorage } from "@/main/preferences-storage";
import { createMemorySessionStorage } from "@/main/session-storage";
import { createFileVaultStorage } from "@/main/vault-storage";
import { createLastPagePreference } from "@/renderer/last-page";
import { createDesktopStayKeyClient } from "@/renderer/stay-key-client";

import type { ClientHost } from "@/main/client-host";
import type { StayKeyBridge } from "@/shared/client-messages";

const onboarding = {
  pin: "123456",
  recoveryQuestion: "第一只宠物的名字",
  recoveryAnswer: "Mochi the cat",
};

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
  vi.unstubAllGlobals();
  await rm(userDataDir, { recursive: true, force: true });
});

function loopbackBridge(host: ClientHost): StayKeyBridge {
  const listeners = new Set<(payload: unknown) => void>();
  host.subscribe((event) => {
    for (const listener of listeners) {
      listener(event);
    }
  });
  return {
    request: (request) => host.handle(request),
    onState(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

function hostPorts() {
  return {
    getAppInfo: () => ({
      version: "0.2.0",
      brandIconUrl: "/icon128.png",
      smallIconUrl: "/icon48.png",
    }),
    openExternalUrl: async () => undefined,
    copySecret: async () => undefined,
    vaultStorage: createFileVaultStorage(vaultFile),
    sessionStorage: createMemorySessionStorage(),
    preferences: createPreferencesStorage(preferencesFile),
  };
}

async function mountApp(host: ClientHost) {
  const bridge = loopbackBridge(host);
  const client = createDesktopStayKeyClient(bridge);
  const lastPage = createLastPagePreference(bridge);
  await lastPage.load();
  lastPage.restoreOnUnlock(client);
  render(<StayKeyApp client={client} onAppPathChange={lastPage.onAppPathChange} />);
  return { bridge, client, lastPage };
}

async function unlockedApp() {
  const host = createClientHost(hostPorts());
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

  const restarted = createClientHost(hostPorts());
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
  const restarted = createClientHost(hostPorts());
  await restarted.handle({ type: "hydrate" });
  expect(await restarted.handle({ type: "unlock-pin", pin: onboarding.pin })).toMatchObject({
    ok: true,
    result: { ok: true },
  });
  await mountApp(restarted);

  expect(await screen.findByRole("heading", { name: "设置" })).toBeTruthy();
});
