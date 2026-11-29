import { expect, it } from "vitest";

import { createClientHost } from "@/main/client-host";

import type { ClientHost } from "@/main/client-host";

async function resultOf(host: ClientHost, request: unknown) {
  const response = await host.handle(request);
  if (!response.ok) {
    throw new Error(response.error);
  }
  return response.result;
}

function fakePorts() {
  const opened: string[] = [];
  return {
    opened,
    ports: {
      getAppInfo: () => ({
        version: "0.2.0",
        brandIconUrl: "file:///app/icon128.png",
        smallIconUrl: "file:///app/icon48.png",
      }),
      openExternalUrl: async (url: string) => {
        opened.push(url);
      },
    },
  };
}

it("hydrate 返回尚未创建保险库的可观察状态", async () => {
  const { ports } = fakePorts();
  const host = createClientHost(ports);

  const response = await host.handle({ type: "hydrate" });

  expect(response).toMatchObject({
    ok: true,
    state: {
      hydrated: true,
      hasVault: false,
      unlocked: false,
      entries: [],
      sync: { status: "local-only" },
      appInfo: { version: "0.2.0", smallIconUrl: "file:///app/icon48.png" },
    },
  });
});

it("只把 http/https 链接交给系统浏览器", async () => {
  const { ports, opened } = fakePorts();
  const host = createClientHost(ports);
  const issuesUrl = "https://github.com/chunyangqiao/stay-key/issues";

  await expect(host.handle({ type: "open-url", url: issuesUrl })).resolves.toMatchObject({
    ok: true,
  });
  expect(opened).toEqual([issuesUrl]);

  for (const url of [
    "file:///etc/passwd",
    "javascript:alert(1)",
    "chrome://settings",
    "http://",
    "不是链接",
  ]) {
    await expect(host.handle({ type: "open-url", url })).resolves.toMatchObject({ ok: false });
  }
  expect(opened).toEqual([issuesUrl]);
});

it("保险库命令显式失败，不伪造已创建的保险库", async () => {
  const { ports } = fakePorts();
  const host = createClientHost(ports);
  await host.handle({ type: "hydrate" });

  const created = await host.handle({
    type: "create-vault",
    input: { pin: "123456", recoveryQuestion: "First pet", recoveryAnswer: "Mochi the cat" },
  });

  expect(created).toEqual({ ok: false, error: "Desktop 保险库尚未接入。" });
  expect(await host.handle({ type: "hydrate" })).toMatchObject({
    ok: true,
    state: { hasVault: false, unlocked: false, entries: [] },
  });
});

it("Desktop 不谎报当前站点与浏览器快捷键", async () => {
  const { ports } = fakePorts();
  const host = createClientHost(ports);

  expect(await resultOf(host, { type: "get-active-host" })).toBeUndefined();
  expect(await resultOf(host, { type: "get-action-shortcut" })).toBeUndefined();
  expect(await resultOf(host, { type: "open-shortcuts" })).toBe(false);
});

it("剪贴板命令报告剪贴板未接入，而不是保险库", async () => {
  const { ports } = fakePorts();
  const host = createClientHost(ports);

  expect(await host.handle({ type: "copy-text", value: "secret" })).toEqual({
    ok: false,
    error: "Desktop 剪贴板尚未接入。",
  });
});

it("拒绝畸形请求，且不触发任何宿主能力", async () => {
  const { ports, opened } = fakePorts();
  const host = createClientHost(ports);

  for (const payload of [
    { type: "unlock-pin", pin: 123456 },
    { type: "open-url" },
    { type: "save-entries", entries: [{ host: "example.com" }], sessionId: "session-1" },
    { type: "未知请求" },
    null,
    "open-url",
  ]) {
    expect(await host.handle(payload)).toEqual({ ok: false, error: "请求格式不正确" });
  }
  expect(opened).toEqual([]);
});
