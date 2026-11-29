import { expect, it } from "vitest";

import { createAppLifecycle } from "@/main/lifecycle";

function fakeDesktop() {
  const state = { windowVisible: true, dockVisible: true, running: true };
  return {
    state,
    ports: {
      hideWindow: () => {
        state.windowVisible = false;
      },
      showWindow: () => {
        state.windowVisible = true;
      },
      setDockVisible: (visible: boolean) => {
        state.dockVisible = visible;
      },
      quitApp: () => {
        state.running = false;
      },
    },
  };
}

it("关闭主窗口后隐藏窗口与 Dock 图标，进程继续运行", () => {
  const host = fakeDesktop();
  const lifecycle = createAppLifecycle(host.ports);

  expect(lifecycle.interceptClose()).toBe(true);
  expect(host.state).toEqual({ windowVisible: false, dockVisible: false, running: true });
});

it("从托盘恢复时重新显示窗口与 Dock 图标", () => {
  const host = fakeDesktop();
  const lifecycle = createAppLifecycle(host.ports);
  lifecycle.interceptClose();

  lifecycle.show();

  expect(host.state).toEqual({ windowVisible: true, dockVisible: true, running: true });
});

it("Quit 停止进程，并放行后续关窗", () => {
  const host = fakeDesktop();
  const lifecycle = createAppLifecycle(host.ports);
  lifecycle.interceptClose();

  lifecycle.quit();

  expect(host.state.running).toBe(false);
  expect(lifecycle.interceptClose()).toBe(false);
});

it("系统退出流程放行关窗，窗口不会又被隐藏到托盘", () => {
  const host = fakeDesktop();
  const lifecycle = createAppLifecycle(host.ports);

  lifecycle.beginQuit();

  expect(lifecycle.interceptClose()).toBe(false);
  expect(host.state).toEqual({ windowVisible: true, dockVisible: true, running: true });
});
