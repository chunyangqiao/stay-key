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

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(tmpdir(), "stay-key-entry-file-"));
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
  const host = createClientHost(hostPorts(dir, ports));
  const created = await host.handle({ type: "create-vault", input: onboarding });
  if (!created.ok || !created.state.sessionId) {
    throw new Error("测试保险库未解锁");
  }
  return { host, sessionId: created.state.sessionId };
}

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
    expect(await Promise.race([pickerOpened.promise.then(() => "opened"), request])).toBe("opened");
    await host.lock("system");
    await host.handle({ type: "unlock-pin", pin: onboarding.pin });
  } finally {
    picker.resolve(file);
    await request;
  }

  await expect(request).resolves.toMatchObject({ ok: true, result: false });
  expect(await fs.readFile(file)).toEqual(original);
  expect((await fs.readdir(dir)).sort()).toEqual(["entries.json", "vault.json"]);
});

it.each([true, false])("原子替换期间锁定会回滚导出（目标已存在：%s）", async (existing) => {
  const file = path.join(dir, "entries.json");
  const original = Buffer.from([0xff, 0x00, 0xfe]);
  if (existing) {
    await fs.writeFile(file, original);
  }
  const { host, sessionId } = await unlockedHost({ selectEntryFileToSave: async () => file });
  vi.mocked(fs.rename).mockImplementationOnce(async (from, to) => {
    await realFs.rename(from, to);
    await host.lock("system");
  });

  await expect(host.handle({ type: "write-entry-file", sessionId })).resolves.toMatchObject({
    ok: true,
    result: false,
    state: { unlocked: false },
  });

  if (existing) {
    expect(await fs.readFile(file)).toEqual(original);
  }
  expect((await fs.readdir(dir)).sort()).toEqual(
    existing ? ["entries.json", "vault.json"] : ["vault.json"],
  );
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
  expect((await fs.readdir(dir)).sort()).toEqual(["entries.json", "vault.json"]);
});

it("提交已确认的导入时收到锁定请求，保险库保留原始内容", async () => {
  const { host, sessionId } = await unlockedHost({});
  const vault = path.join(dir, "vault.json");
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
