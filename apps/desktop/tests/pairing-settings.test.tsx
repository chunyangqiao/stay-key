// @vitest-environment jsdom
import { webcrypto } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { StayKeyApp } from "@stay-key/ui";
import { clearStagedAppPath } from "@stay-key/ui/paths";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createFileClientCredentialStore } from "@/main/client-credentials";
import { createClientHost } from "@/main/client-host";
import { createPairingManager } from "@/main/pairing";
import { createLastPagePreference } from "@/renderer/last-page";
import { createDesktopStayKeyClient } from "@/renderer/stay-key-client";

import { createTestProtector, hostPorts, loopbackBridge, onboarding } from "./helpers";

import type { PairingManager } from "@/main/pairing";

let userDataDir: string;

beforeEach(async () => {
  vi.stubGlobal("crypto", webcrypto);
  userDataDir = await mkdtemp(path.join(tmpdir(), "stay-key-pairing-ui-"));
});

afterEach(async () => {
  cleanup();
  clearStagedAppPath();
  vi.unstubAllGlobals();
  await rm(userDataDir, { recursive: true, force: true });
});

async function unlockedApp(pairing: PairingManager) {
  const host = createClientHost({ ...hostPorts(userDataDir), pairing });
  await host.handle({ type: "hydrate" });
  const created = await host.handle({ type: "create-vault", input: onboarding });
  if (!created.ok) {
    throw new Error(created.error);
  }

  const bridge = loopbackBridge(host);
  const client = createDesktopStayKeyClient(bridge);
  const lastPage = createLastPagePreference(bridge);
  await lastPage.load();
  lastPage.restoreOnUnlock(client);
  render(<StayKeyApp client={client} onAppPathChange={lastPage.onAppPathChange} />);
  await screen.findByRole("button", { name: "保存密码" });
  return { client, host };
}

function pairingManager(available = true) {
  const credentials = createFileClientCredentialStore(
    path.join(userDataDir, "paired-clients.json"),
    createTestProtector(available),
  );
  let codesIssued = 0;
  return createPairingManager({
    credentials,
    createCode: () => (codesIssued++ === 0 ? "ABCD2345" : "EFGH6789"),
  });
}

it("renderer 保留成功生成的配对码结果", async () => {
  const pairing = pairingManager();
  const host = createClientHost({ ...hostPorts(userDataDir), pairing });
  await host.handle({ type: "authorize-migration" });
  const client = createDesktopStayKeyClient(loopbackBridge(host));

  await expect(client.createPairingCode?.()).resolves.toMatchObject({
    ok: true,
    code: { value: "ABCD2345" },
  });
});

it("无保险库 Desktop 显式授权迁移后可生成配对码且不创建保险库", async () => {
  const pairing = pairingManager();
  const host = createClientHost({ ...hostPorts(userDataDir), pairing });
  const bridge = loopbackBridge(host);
  const client = createDesktopStayKeyClient(bridge);
  render(<StayKeyApp client={client} />);

  expect(await screen.findByRole("heading", { name: "Stay Key" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "授权 Extension 迁移" }));

  expect(await screen.findByRole("heading", { name: "已连接的设备" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "生成配对码" }));
  await waitFor(() => expect(screen.getByLabelText("配对码").textContent).toBe("ABCD-2345"));
  expect(await host.handle({ type: "hydrate" })).toMatchObject({
    ok: true,
    state: { hasVault: false, unlocked: false, migrationAuthorized: true },
  });
});

it("Desktop 设置中生成一次性配对码并显示已授权客户端", async () => {
  const pairing = pairingManager();
  const { host } = await unlockedApp(pairing);

  fireEvent.click(screen.getByRole("button", { name: "设置" }));
  const devices = await screen.findByRole("button", { name: /已连接的设备/ });
  expect(devices.textContent).toContain("未配对");
  fireEvent.click(devices);

  expect(await screen.findByRole("heading", { name: "已连接的设备" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "生成配对码" }));
  await waitFor(() => expect(screen.getByLabelText("配对码").textContent).toBe("ABCD-2345"));
  expect(screen.getByText(/仅可使用一次/)).toBeTruthy();

  expect(await pairing.redeem("ABCD-2345", "工作资料")).toMatchObject({ ok: true });

  expect(await screen.findByText("工作资料")).toBeTruthy();
  await waitFor(() => expect(screen.queryByLabelText("配对码")?.textContent).toBe("尚未生成"));
  await host.handle({ type: "get-last-page" });
});

it("系统凭据存储不可用时停用配对并说明原因", async () => {
  const { host } = await unlockedApp(pairingManager(false));

  fireEvent.click(screen.getByRole("button", { name: "设置" }));
  fireEvent.click(await screen.findByRole("button", { name: /已连接的设备/ }));

  expect(await screen.findByText("系统凭据存储不可用")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "生成配对码" })).toBeNull();
  await host.handle({ type: "get-last-page" });
});

it("凭据存储不可用时优先显示凭据问题而非同步服务状态", async () => {
  const pairing = pairingManager(false);
  pairing.setServiceAvailable(false);
  const { host } = await unlockedApp(pairing);

  fireEvent.click(screen.getByRole("button", { name: "设置" }));
  fireEvent.click(await screen.findByRole("button", { name: /已连接的设备/ }));

  expect(await screen.findByText("系统凭据存储不可用")).toBeTruthy();
  expect(screen.queryByText("本地同步服务未运行")).toBeNull();
  await host.handle({ type: "get-last-page" });
});

it("可以单独重命名和撤销一个扩展，撤销前说明离线限制并要求确认", async () => {
  const pairing = pairingManager();
  const { host } = await unlockedApp(pairing);
  pairing.createCode();
  await expect(pairing.redeem("ABCD2345", "工作资料")).resolves.toMatchObject({ ok: true });
  pairing.createCode();
  await expect(pairing.redeem("EFGH6789", "个人资料")).resolves.toMatchObject({ ok: true });
  fireEvent.click(screen.getByRole("button", { name: "设置" }));
  fireEvent.click(await screen.findByRole("button", { name: /已连接的设备/ }));

  const work = within(await screen.findByRole("listitem", { name: /工作资料/ }));
  expect(work.getByText("最近连接：从未连接")).toBeTruthy();
  expect(work.getByText("最近同步：从未同步")).toBeTruthy();
  expect(work.getByText("同步状态：尚无可同步的保险库")).toBeTruthy();
  fireEvent.click(work.getByRole("button", { name: /重命名/ }));
  fireEvent.change(work.getByRole("textbox", { name: "客户端名称" }), {
    target: { value: "工作 Chrome" },
  });
  fireEvent.click(work.getByRole("button", { name: "保存名称" }));
  await screen.findByRole("listitem", { name: /工作 Chrome/ });

  fireEvent.click(work.getByRole("button", { name: /撤销配对/ }));
  const first = within(screen.getByRole("dialog", { name: /撤销/ }));
  expect(first.getByText(/离线.*重新连接.*清理/)).toBeTruthy();
  fireEvent.click(first.getByRole("button", { name: "取消" }));
  expect(screen.queryByRole("dialog", { name: /撤销/ })).toBeNull();
  expect(work.getByText("工作 Chrome")).toBeTruthy();

  fireEvent.click(work.getByRole("button", { name: /撤销配对/ }));
  fireEvent.click(screen.getByRole("button", { name: "确认撤销" }));
  await waitFor(() => expect(screen.queryByText("工作 Chrome")).toBeNull());
  expect(screen.getByRole("listitem", { name: /个人资料/ })).toBeTruthy();
  await host.handle({ type: "get-last-page" });
});

it("锁定后即使旧界面持有原会话 ID，Desktop 也不接受撤销请求", async () => {
  const pairing = pairingManager();
  const { client, host } = await unlockedApp(pairing);
  const sessionId = client.getSnapshot().sessionId;
  const code = pairing.createCode();
  if (!code.ok) {
    throw new Error(code.error.code);
  }
  const paired = await pairing.redeem(code.code.value, "工作资料");
  if (!paired.ok) {
    throw new Error(paired.error.code);
  }
  await host.lock("system");
  await expect(
    host.handle({
      type: "revoke-paired-client",
      clientId: paired.client.clientId,
      sessionId,
    }),
  ).resolves.toEqual({ ok: false, error: "请先解锁保险库" });
  expect(pairing.snapshot().clients).toHaveLength(1);
});

it("本地同步服务未运行时停用配对并说明原因", async () => {
  const pairing = pairingManager();
  pairing.setServiceAvailable(false);
  const { host } = await unlockedApp(pairing);

  fireEvent.click(screen.getByRole("button", { name: "设置" }));
  fireEvent.click(await screen.findByRole("button", { name: /已连接的设备/ }));

  expect(await screen.findByText("本地同步服务未运行")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "生成配对码" })).toBeNull();
  await host.handle({ type: "get-last-page" });
});
