// @vitest-environment jsdom
import { webcrypto } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { StayKeyApp, Toaster } from "@stay-key/ui";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createClientHost } from "@/main/client-host";
import { createDesktopStayKeyClient } from "@/renderer/stay-key-client";

import { hostPorts, loopbackBridge, onboarding } from "./helpers";

import type { ClientHostPorts } from "@/main/client-host";

let tempDir: string;

beforeEach(async () => {
  // jsdom's crypto lacks subtle; the real host needs Node's webcrypto.
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  tempDir = await mkdtemp(path.join(tmpdir(), "stay-key-workflow-"));
});

afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  await rm(tempDir, { recursive: true, force: true });
});

async function unlockedApp(ports: Partial<ClientHostPorts> = {}) {
  const copied: { value: string; clearAfterMs: number }[] = [];
  const host = createClientHost(
    hostPorts(path.join(tempDir, "profile"), {
      copySecret: async (value, clearAfterMs) => {
        copied.push({ value, clearAfterMs });
      },
      ...ports,
    }),
  );
  // create-vault alone leaves hydrated false; the app hydrates before any vault operation.
  await host.handle({ type: "hydrate" });
  const created = await host.handle({ type: "create-vault", input: onboarding });
  if (!created.ok) {
    throw new Error(created.error);
  }
  const client = createDesktopStayKeyClient(loopbackBridge(host));
  render(
    <>
      <StayKeyApp client={client} />
      <Toaster />
    </>,
  );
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

it("确认明文警告后才选择导出位置，文件只包含非空条目的公开格式字段", async () => {
  const file = path.join(tempDir, "entries.json");
  const selectEntryFileToSave = vi.fn(async () => file);
  const { host, sessionId } = await unlockedApp({ selectEntryFileToSave });
  await host.handle({
    type: "save-entries",
    entries: [entry, { ...entry, id: "empty", host: "", username: "", password: "" }],
    sessionId,
  });

  fireEvent.click(screen.getByRole("button", { name: "设置" }));
  fireEvent.click(await screen.findByRole("button", { name: "导出条目" }));
  expect(await screen.findByText(/导出的文件包含明文密码/)).toBeTruthy();
  expect(selectEntryFileToSave).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "继续导出" }));
  await waitFor(async () => {
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
      version: 1,
      entries: [{ host: "example.com", username: "alice", password: "s3cret", tags: ["工作"] }],
    });
  });
  await waitFor(() => expect(screen.queryByRole("button", { name: "继续导出" })).toBeNull());
});

it("拒绝无效的条目文件，并在确认后合并有效文件而不覆盖已有条目", async () => {
  const file = path.join(tempDir, "entries.json");
  await writeFile(file, '{"version":2,"entries":[]}');
  const { host, client, sessionId } = await unlockedApp({
    selectEntryFileToOpen: async () => file,
  });
  const untouched = { ...entry, id: "untouched", host: "untouched.example" };
  await host.handle({ type: "save-entries", entries: [entry, untouched], sessionId });

  fireEvent.click(screen.getByRole("button", { name: "设置" }));
  const importButton = await screen.findByRole("button", { name: "导入条目" });
  fireEvent.click(importButton);
  expect(await screen.findByText("版本不受支持")).toBeTruthy();
  expect(client.getSnapshot().entries).toEqual([entry, untouched]);

  const duplicate = {
    host: "example.com",
    username: "alice",
    password: "s3cret",
    tags: ["工作"],
  };
  await writeFile(
    file,
    JSON.stringify({
      version: 1,
      entries: [
        duplicate,
        { host: "", username: "", password: "", tags: ["空"] },
        { ...duplicate, password: "different" },
      ],
    }),
  );
  fireEvent.click(importButton);
  expect(await screen.findByText(/将新增 1 条条目，跳过 1 条/)).toBeTruthy();
  expect(client.getSnapshot().entries).toEqual([entry, untouched]);

  const synced = { ...entry, id: "synced", host: "synced.example" };
  await host.handle({ type: "save-entries", entries: [entry, untouched, synced], sessionId });
  fireEvent.click(screen.getByRole("button", { name: "导入" }));
  expect(await screen.findByText("保险库条目已更新，请重新操作。")).toBeTruthy();
  expect(client.getSnapshot().entries).toEqual([entry, untouched, synced]);

  fireEvent.click(importButton);
  fireEvent.click(await screen.findByRole("button", { name: "导入" }));
  expect(await screen.findByText("已新增 1 条，跳过 1 条。")).toBeTruthy();
  expect(client.getSnapshot().entries).toEqual([
    entry,
    untouched,
    synced,
    expect.objectContaining({ ...duplicate, password: "different" }),
  ]);
});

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
