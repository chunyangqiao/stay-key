import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createSecretClipboard } from "@/main/clipboard";

function fakeClipboard() {
  let text = "";
  return {
    async writeText(value: string) {
      text = value;
    },
    async readText() {
      return text;
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

it("复制立即写入，延时到达后清除仍未变化的剪贴板", async () => {
  const clipboard = fakeClipboard();
  const secrets = createSecretClipboard(clipboard);

  await secrets.copy("s3cret", 30_000);
  expect(await clipboard.readText()).toBe("s3cret");

  await vi.advanceTimersByTimeAsync(29_999);
  expect(await clipboard.readText()).toBe("s3cret");

  await vi.advanceTimersByTimeAsync(1);
  expect(await clipboard.readText()).toBe("");
});

it("剪贴板内容已被用户替换时，延时到达后不清除新内容", async () => {
  const clipboard = fakeClipboard();
  const secrets = createSecretClipboard(clipboard);

  await secrets.copy("s3cret", 30_000);
  await clipboard.writeText("用户自己复制的内容");

  await vi.advanceTimersByTimeAsync(30_000);
  expect(await clipboard.readText()).toBe("用户自己复制的内容");
});

it("再次复制同一条秘密时重置清除延时，旧定时器不提前清除", async () => {
  const clipboard = fakeClipboard();
  const secrets = createSecretClipboard(clipboard);

  await secrets.copy("s3cret", 30_000);
  await vi.advanceTimersByTimeAsync(20_000);
  await secrets.copy("s3cret", 30_000);

  await vi.advanceTimersByTimeAsync(10_000);
  expect(await clipboard.readText()).toBe("s3cret");

  await vi.advanceTimersByTimeAsync(20_000);
  expect(await clipboard.readText()).toBe("");
});

it("读取剪贴板失败时仍尽力清除秘密", async () => {
  const clipboard = fakeClipboard();
  const secrets = createSecretClipboard({
    writeText: (value) => clipboard.writeText(value),
    readText: async () => {
      throw new Error("clipboard read blocked");
    },
  });

  await secrets.copy("s3cret", 30_000);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(await clipboard.readText()).toBe("");
});

it("退出前立即清除仍在等待定时的秘密", async () => {
  const clipboard = fakeClipboard();
  const secrets = createSecretClipboard(clipboard);

  await secrets.copy("s3cret", 30_000);
  await secrets.clearPending();

  expect(await clipboard.readText()).toBe("");
  await vi.advanceTimersByTimeAsync(30_000);
  expect(await clipboard.readText()).toBe("");
});

it("退出前不清除用户已经替换的剪贴板内容", async () => {
  const clipboard = fakeClipboard();
  const secrets = createSecretClipboard(clipboard);

  await secrets.copy("s3cret", 30_000);
  await clipboard.writeText("用户自己复制的内容");
  await secrets.clearPending();

  expect(await clipboard.readText()).toBe("用户自己复制的内容");
});
