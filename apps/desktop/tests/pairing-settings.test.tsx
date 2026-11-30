// @vitest-environment jsdom
import { webcrypto } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { StayKeyApp } from "@stay-key/ui";
import { clearStagedAppPath } from "@stay-key/ui/paths";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
  return createPairingManager({ credentials, createCode: () => "ABCD2345" });
}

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
