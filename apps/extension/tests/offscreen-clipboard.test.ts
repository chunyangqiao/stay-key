// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";

import { CLIPBOARD_TARGET } from "../src/shared/chrome/clipboard";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
  document.body.innerHTML = "";
});

it("clears a copied secret when reading the clipboard fails", async () => {
  vi.useFakeTimers();
  document.body.innerHTML = "<textarea></textarea>";
  const field = document.querySelector("textarea");
  if (field === null) {
    throw new Error("expected a clipboard field");
  }
  let clipboard = "";
  const execCommand = vi.fn((command: string) => {
    if (command !== "copy") {
      return false;
    }
    const event = new Event("copy", { cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: {
        setData: (_type: string, value: string) => {
          clipboard = value;
        },
      },
    });
    field.dispatchEvent(event);
    return true;
  });
  Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand });
  let listener:
    | ((message: unknown, sender: unknown, respond: (value: boolean) => void) => void)
    | undefined;
  vi.stubGlobal("chrome", {
    runtime: {
      id: "test",
      onMessage: {
        addListener: (next: typeof listener) => {
          listener = next;
        },
      },
    },
  });

  await import("../src/offscreen/clipboard");
  const respond = vi.fn();
  listener?.(
    { target: CLIPBOARD_TARGET, value: "secret", clearAfterMs: 1_000 },
    { id: "test" },
    respond,
  );

  expect(respond).toHaveBeenCalledWith(true);
  expect(clipboard).toBe("secret");
  await vi.advanceTimersByTimeAsync(1_000);
  expect(clipboard).toBe("");
  expect(execCommand.mock.calls.filter(([command]) => command === "copy")).toHaveLength(2);
});
