// @vitest-environment jsdom
import { webcrypto } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { StayKeyApp } from "@stay-key/ui";
import { createClientHost } from "@/main/client-host";
import { createPreferencesStorage } from "@/main/preferences-storage";
import { createMemorySessionStorage } from "@/main/session-storage";
import { createFileVaultStorage } from "@/main/vault-storage";
import { createDesktopStayKeyClient } from "@/renderer/stay-key-client";

import type { ClientHost } from "@/main/client-host";
import type { StayKeyBridge } from "@/shared/client-messages";

const onboarding = {
  pin: "123456",
  recoveryQuestion: "第一只宠物的名字",
  recoveryAnswer: "Mochi the cat",
};

let userDataDir: string;

beforeEach(async () => {
  // jsdom's crypto lacks subtle; the real host needs Node's webcrypto.
  vi.stubGlobal("crypto", webcrypto);
  userDataDir = await mkdtemp(path.join(tmpdir(), "stay-key-workflow-"));
});

afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  await rm(userDataDir, { recursive: true, force: true });
});

// Models the IPC boundary: requests reach the host and state events reach the renderer, as preload relays them.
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

async function unlockedApp() {
  const copied: { value: string; clearAfterMs: number }[] = [];
  const host = createClientHost({
    getAppInfo: () => ({
      version: "0.2.0",
      brandIconUrl: "/icon128.png",
      smallIconUrl: "/icon48.png",
    }),
    openExternalUrl: async () => undefined,
    copySecret: async (value, clearAfterMs) => {
      copied.push({ value, clearAfterMs });
    },
    vaultStorage: createFileVaultStorage(path.join(userDataDir, "vault.json")),
    sessionStorage: createMemorySessionStorage(),
    preferences: createPreferencesStorage(path.join(userDataDir, "preferences.json")),
  });
  // create-vault alone leaves hydrated false; the app hydrates before any vault operation.
  await host.handle({ type: "hydrate" });
  const created = await host.handle({ type: "create-vault", input: onboarding });
  if (!created.ok) {
    throw new Error(created.error);
  }
  const client = createDesktopStayKeyClient(loopbackBridge(host));
  render(<StayKeyApp client={client} />);
  await screen.findByRole("button", { name: "保存密码" });
  return { host, client, copied, sessionId: created.state.sessionId ?? "" };
}

it("通过共享 UI 创建条目并搜索筛选", async () => {
  const { client } = await unlockedApp();

  fireEvent.click(screen.getByRole("button", { name: "保存密码" }));
  fireEvent.change(screen.getByLabelText("网站"), { target: { value: "example.com" } });
  fireEvent.change(screen.getByLabelText("账号"), { target: { value: "alice" } });
  fireEvent.change(screen.getByLabelText("密码"), { target: { value: "s3cret" } });
  fireEvent.click(screen.getByRole("button", { name: "保存" }));

  expect(await screen.findByText("example.com")).toBeTruthy();
  expect(client.getSnapshot().entries).toEqual([
    expect.objectContaining({ host: "example.com", username: "alice", password: "s3cret" }),
  ]);

  fireEvent.change(screen.getByLabelText("搜索账号或站点"), { target: { value: "没有这个站" } });
  expect(await screen.findByText("没有匹配的条目")).toBeTruthy();

  fireEvent.change(screen.getByLabelText("搜索账号或站点"), { target: { value: "alice" } });
  expect(await screen.findByText("example.com")).toBeTruthy();
});

const entry = {
  id: "entry-1",
  host: "example.com",
  username: "alice",
  password: "s3cret",
  tags: ["工作"],
  updatedAt: "2026-11-29T00:00:00.000Z",
};

it("复制账号和密码只走窄能力剪贴板，并按偏好延时清除", async () => {
  const { host, copied, sessionId } = await unlockedApp();
  await host.handle({ type: "save-entries", entries: [entry], sessionId });

  fireEvent.click(await screen.findByRole("button", { name: /example\.com/ }));
  fireEvent.click(await screen.findByRole("button", { name: "复制账号" }));
  fireEvent.click(screen.getByRole("button", { name: "复制密码" }));

  await waitFor(() =>
    expect(copied).toEqual([
      { value: "alice", clearAfterMs: 30_000 },
      { value: "s3cret", clearAfterMs: 30_000 },
    ]),
  );
});

it("通过共享 UI 编辑并删除条目", async () => {
  const { host, client, sessionId } = await unlockedApp();
  await host.handle({ type: "save-entries", entries: [entry], sessionId });

  fireEvent.click(await screen.findByRole("button", { name: /example\.com/ }));
  fireEvent.click(await screen.findByRole("button", { name: "编辑" }));
  fireEvent.change(screen.getByLabelText("密码"), { target: { value: "new-secret" } });
  fireEvent.click(screen.getByRole("button", { name: "保存" }));

  await waitFor(() =>
    expect(client.getSnapshot().entries).toEqual([
      expect.objectContaining({ id: "entry-1", password: "new-secret" }),
    ]),
  );

  fireEvent.click(await screen.findByRole("button", { name: "编辑" }));
  fireEvent.click(screen.getByRole("button", { name: "删除" }));

  expect(await screen.findByText("保险库为空")).toBeTruthy();
  expect(client.getSnapshot().entries).toEqual([]);
});

it("列表掩码隐藏账号，编辑器可切换密码可见性", async () => {
  const { host, sessionId } = await unlockedApp();
  await host.handle({ type: "save-entries", entries: [entry], sessionId });

  fireEvent.click(await screen.findByRole("button", { name: /example\.com/ }));
  expect(await screen.findByText("al***ce")).toBeTruthy();
  expect(screen.queryByText("alice")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "编辑" }));
  const password = screen.getByLabelText("密码") as HTMLInputElement;
  expect(password.type).toBe("password");
  fireEvent.click(screen.getByRole("button", { name: "显示密码" }));
  expect(password.type).toBe("text");
  expect(password.value).toBe("s3cret");
});

it("离开当前页面后明文草稿不可重入", async () => {
  await unlockedApp();

  fireEvent.click(screen.getByRole("button", { name: "保存密码" }));
  fireEvent.change(screen.getByLabelText("密码"), { target: { value: "draft-secret" } });
  fireEvent.click(screen.getByRole("button", { name: "返回" }));
  fireEvent.click(screen.getByRole("button", { name: "设置" }));

  expect(await screen.findByRole("heading", { name: "设置" })).toBeTruthy();
  expect(screen.queryByDisplayValue("draft-secret")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "返回" }));
  fireEvent.click(await screen.findByRole("button", { name: "保存密码" }));
  expect((screen.getByLabelText("密码") as HTMLInputElement).value).toBe("");
  expect(screen.queryByDisplayValue("draft-secret")).toBeNull();
});

it("锁定后明文条目与草稿不保留，解锁后编辑器从头开始", async () => {
  const { host, client, sessionId } = await unlockedApp();
  await host.handle({ type: "save-entries", entries: [entry], sessionId });

  fireEvent.click(await screen.findByRole("button", { name: /example\.com/ }));
  fireEvent.click(await screen.findByRole("button", { name: "编辑" }));
  expect((screen.getByLabelText("密码") as HTMLInputElement).value).toBe("s3cret");

  await host.lock("system");

  expect(await screen.findByRole("heading", { name: "保险库已锁定" })).toBeTruthy();
  expect(client.getSnapshot().entries).toEqual([]);
  expect(screen.queryByDisplayValue("s3cret")).toBeNull();

  fireEvent.paste(screen.getByLabelText("PIN 码 第 1 位"), {
    clipboardData: { getData: () => "123456" },
  });

  expect(await screen.findByRole("button", { name: "保存密码" })).toBeTruthy();
  expect(screen.queryByLabelText("密码")).toBeNull();
  expect(client.getSnapshot().entries).toEqual([entry]);
});
