import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createIdleLockMonitor } from "@/main/idle-lock";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

function fakePorts(
  overrides: { isFocused?: () => boolean; getSystemIdleSeconds?: () => number } = {},
) {
  return {
    isFocused: vi.fn(overrides.isFocused ?? (() => true)),
    getSystemIdleSeconds: vi.fn(overrides.getSystemIdleSeconds ?? (() => 0)),
    touchActivity: vi.fn(async () => undefined),
    checkIdleLock: vi.fn(async () => undefined),
    reportFailure: vi.fn(),
  };
}

it("窗口未聚焦时，系统活动不延长 Desktop 解锁会话", async () => {
  const ports = fakePorts({ isFocused: () => false });
  const stop = createIdleLockMonitor(ports, 10_000);

  await vi.advanceTimersByTimeAsync(10_000);

  expect(ports.touchActivity).not.toHaveBeenCalled();
  expect(ports.checkIdleLock).toHaveBeenCalledOnce();
  stop();
});

it("窗口聚焦且本机最近有活动时延长 Desktop 解锁会话", async () => {
  const ports = fakePorts();
  const stop = createIdleLockMonitor(ports, 10_000);

  await vi.advanceTimersByTimeAsync(10_000);

  expect(ports.touchActivity).toHaveBeenCalledOnce();
  expect(ports.checkIdleLock).toHaveBeenCalledOnce();
  stop();
});

it("停止监控后不再检查空闲锁定", async () => {
  const ports = fakePorts();
  const stop = createIdleLockMonitor(ports, 10_000);

  stop();
  await vi.advanceTimersByTimeAsync(20_000);

  expect(ports.touchActivity).not.toHaveBeenCalled();
  expect(ports.checkIdleLock).not.toHaveBeenCalled();
});
