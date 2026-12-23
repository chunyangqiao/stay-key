import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createClientHost } from "@/main/client-host";

import { hostPorts, onboarding } from "./helpers";

import type { ClientHostPorts } from "@/main/client-host";

vi.mock("node:fs/promises", { spy: true });

const realFs = await vi.importActual<typeof fs>("node:fs/promises");
let dir: string;
let profile: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(tmpdir(), "stay-key-entry-file-"));
  profile = path.join(dir, "profile");
});

afterEach(async () => {
  vi.resetAllMocks();
  await fs.rm(dir, { recursive: true, force: true });
});

function deferred<T>() {
  let resolve = (_value: T) => {};
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

async function unlockedHost(ports: Partial<ClientHostPorts>) {
  const host = createClientHost(hostPorts(profile, ports));
  const created = await host.handle({ type: "create-vault", input: onboarding });
  if (!created.ok || !created.state.sessionId) {
    throw new Error("测试保险库未解锁");
  }
  return { host, sessionId: created.state.sessionId };
}

it.each([false, true])("拒绝导出覆盖加密保险库（通过目录别名：%s）", async (alias) => {
  const vault = path.join(profile, "vault.json");
  const aliasDir = path.join(dir, "alias");
  const chosenPath = alias ? path.join(aliasDir, "vault.json") : vault;
  const { host, sessionId } = await unlockedHost({
    selectEntryFileToSave: async () => chosenPath,
  });
  if (alias) {
    await fs.symlink(profile, aliasDir, "junction");
  }
  const original = await fs.readFile(vault);

  const response = await host.handle({ type: "write-entry-file", sessionId });

  expect((await fs.readFile(vault)).equals(original)).toBe(true);
  expect(response).toEqual({ ok: false, error: "不能将条目文件导出到应用数据目录。" });
});

it("系统锁定不等待保存对话框，旧会话不能覆盖已选文件", async () => {
  const file = path.join(dir, "entries.json");
  const original = Buffer.from([0xff, 0x00, 0xfe]);
  await fs.writeFile(file, original);
  const pickerOpened = deferred<void>();
  const picker = deferred<string>();
  const { host, sessionId } = await unlockedHost({
    selectEntryFileToSave() {
      pickerOpened.resolve();
      return picker.promise;
    },
  });
  const request = host.handle({ type: "write-entry-file", sessionId });

  try {
    const opened = (async () => {
      await pickerOpened.promise;
      return "opened";
    })();
    expect(await Promise.race([opened, request])).toBe("opened");
    await host.lock("system");
    await host.handle({ type: "unlock-pin", pin: onboarding.pin });
  } finally {
    picker.resolve(file);
    await request;
  }

  await expect(request).resolves.toMatchObject({ ok: true, result: false });
  expect(await fs.readFile(file)).toEqual(original);
  expect((await fs.readdir(dir)).sort()).toEqual(["entries.json", "profile"]);
});

it.each([true, false])(
  "写入导出临时文件期间出现同名文件时拒绝覆盖（支持硬链接：%s）",
  async (supportsLinks) => {
    const file = path.join(dir, "entries.json");
    const { host, sessionId } = await unlockedHost({ selectEntryFileToSave: async () => file });
    vi.mocked(fs.writeFile).mockImplementationOnce(async (target, data, options) => {
      await realFs.writeFile(target, data, options);
      await realFs.writeFile(file, "其他程序创建的文件", { flag: "wx" });
    });
    if (!supportsLinks) {
      vi.mocked(fs.link).mockRejectedValueOnce(
        Object.assign(new Error("Hard links not supported"), { code: "ENOTSUP" }),
      );
    }

    const response = await host.handle({ type: "write-entry-file", sessionId });

    expect(await fs.readFile(file, "utf8")).toBe("其他程序创建的文件");
    expect(response).toEqual({ ok: false, error: "保存位置已出现同名文件，请重新选择。" });
    expect((await fs.readdir(dir)).sort()).toEqual(["entries.json", "profile"]);
  },
);

it.each([true, false])("提交期间锁定会回滚导出（目标已存在：%s）", async (existing) => {
  const file = path.join(dir, "entries.json");
  const original = Buffer.from([0xff, 0x00, 0xfe]);
  if (existing) {
    await fs.writeFile(file, original);
  }
  const { host, sessionId } = await unlockedHost({ selectEntryFileToSave: async () => file });
  if (existing) {
    vi.mocked(fs.rename).mockImplementationOnce(async (from, to) => {
      await realFs.rename(from, to);
      await host.lock("system");
    });
  } else {
    vi.mocked(fs.link).mockImplementationOnce(async (from, to) => {
      await realFs.link(from, to);
      await host.lock("system");
    });
  }

  await expect(host.handle({ type: "write-entry-file", sessionId })).resolves.toMatchObject({
    ok: true,
    result: false,
    state: { unlocked: false },
  });

  if (existing) {
    expect(await fs.readFile(file)).toEqual(original);
  }
  expect((await fs.readdir(dir)).sort()).toEqual(
    existing ? ["entries.json", "profile"] : ["profile"],
  );
});

it("锁定回滚不会移除已被其他程序替换的新文件", async () => {
  const file = path.join(dir, "entries.json");
  const { host, sessionId } = await unlockedHost({ selectEntryFileToSave: async () => file });
  vi.mocked(fs.link).mockImplementationOnce(async (from, to) => {
    await realFs.link(from, to);
    await realFs.rm(to);
    await realFs.writeFile(to, "替换文件", { flag: "wx" });
    await host.lock("system");
  });

  await expect(host.handle({ type: "write-entry-file", sessionId })).resolves.toMatchObject({
    ok: true,
    result: false,
  });
  expect(await fs.readFile(file, "utf8")).toBe("替换文件");
  expect((await fs.readdir(dir)).sort()).toEqual(["entries.json", "profile"]);
});

it("不支持硬链接时，独占创建后写入失败也会清理未完成的导出", async () => {
  const file = path.join(dir, "entries.json");
  const { host, sessionId } = await unlockedHost({ selectEntryFileToSave: async () => file });
  vi.mocked(fs.link).mockRejectedValueOnce(
    Object.assign(new Error("Hard links not supported"), { code: "ENOTSUP" }),
  );
  vi.mocked(fs.open).mockImplementationOnce(async (target, flags, mode) => {
    const handle = await realFs.open(target, flags, mode);
    vi.spyOn(handle, "writeFile").mockImplementationOnce(async () => {
      await handle.write('{"version":');
      throw new Error("磁盘写入失败");
    });
    return handle;
  });

  await expect(host.handle({ type: "write-entry-file", sessionId })).resolves.toEqual({
    ok: false,
    error: "磁盘写入失败",
  });
  expect(await fs.readdir(dir)).toEqual(["profile"]);
});

it("写入中途失败时报告错误，不残留部分明文且保留目标原始字节", async () => {
  const file = path.join(dir, "entries.json");
  const original = Buffer.from([0xff, 0x00, 0xfe]);
  await fs.writeFile(file, original);
  const { host, sessionId } = await unlockedHost({ selectEntryFileToSave: async () => file });
  vi.mocked(fs.writeFile).mockImplementationOnce(async (target, _, options) => {
    await realFs.writeFile(target, '{"version":', options);
    throw new Error("磁盘写入失败");
  });

  await expect(host.handle({ type: "write-entry-file", sessionId })).resolves.toEqual({
    ok: false,
    error: "磁盘写入失败",
  });
  expect(await fs.readFile(file)).toEqual(original);
  expect((await fs.readdir(dir)).sort()).toEqual(["entries.json", "profile"]);
});

it("提交已确认的导入时收到锁定请求，保险库保留原始内容", async () => {
  const { host, sessionId } = await unlockedHost({});
  const vault = path.join(profile, "vault.json");
  const original = await fs.readFile(vault);
  let locking: Promise<void> | undefined;
  vi.mocked(fs.rename).mockImplementationOnce(async (from, to) => {
    await realFs.rename(from, to);
    locking = host.lock("system");
  });

  const saved = await host.handle({
    type: "save-entries",
    sessionId,
    entries: [
      {
        id: "imported-entry",
        host: "imported.example",
        username: "test",
        password: "synthetic",
        tags: [],
        updatedAt: "2026-11-30T00:00:00.000Z",
      },
    ],
  });
  await locking;

  expect(saved).toMatchObject({ ok: true, result: false });
  expect(await fs.readFile(vault)).toEqual(original);
});

it("取消原生对话框不会读写文件，等待导入选取超过空闲时长不会返回内容", async () => {
  let time = 0;
  const file = path.join(dir, "entries.json");
  await fs.writeFile(file, '{"version":1,"entries":[]}');
  const open = vi.fn<() => Promise<string | undefined>>().mockResolvedValueOnce(undefined);
  open.mockImplementationOnce(async () => {
    time += 120_000;
    return file;
  });
  const { host, sessionId } = await unlockedHost({
    now: () => time,
    selectEntryFileToOpen: open,
    selectEntryFileToSave: async () => undefined,
  });
  const read = { type: "read-entry-file", sessionId };

  await expect(host.handle({ type: "write-entry-file", sessionId })).resolves.toMatchObject({
    ok: true,
    result: false,
  });
  await expect(host.handle(read)).resolves.toMatchObject({
    ok: true,
    result: undefined,
    state: { unlocked: true },
  });
  await expect(host.handle(read)).resolves.toMatchObject({
    ok: true,
    result: undefined,
    state: { unlocked: false, lockReason: "idle" },
  });
  expect(await fs.readFile(file, "utf8")).toBe('{"version":1,"entries":[]}');
});
