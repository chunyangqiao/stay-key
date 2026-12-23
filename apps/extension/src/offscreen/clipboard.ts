import { CLIPBOARD_TARGET } from "@/shared/chrome/clipboard";

const field = document.querySelector("textarea");
if (field === null) {
  throw new Error("Missing offscreen clipboard field.");
}
const clipboardField = field;
let clearTimer: ReturnType<typeof setTimeout> | undefined;

// An offscreen document cannot gain the focus required by the Async Clipboard API.
function writeText(value: string): boolean {
  clipboardField.value = " ";
  clipboardField.select();
  let written = false;
  const copy = (event: ClipboardEvent) => {
    event.preventDefault();
    if (event.clipboardData !== null) {
      event.clipboardData.setData("text/plain", value);
      written = true;
    }
  };
  clipboardField.addEventListener("copy", copy);
  try {
    return document.execCommand("copy") && written;
  } finally {
    clipboardField.value = "";
    clipboardField.removeEventListener("copy", copy);
  }
}

function readText(): string | undefined {
  clipboardField.focus();
  let value: string | undefined;
  const paste = (event: ClipboardEvent) => {
    event.preventDefault();
    value = event.clipboardData?.getData("text/plain");
  };
  clipboardField.addEventListener("paste", paste);
  try {
    return document.execCommand("paste") ? value : undefined;
  } finally {
    clipboardField.removeEventListener("paste", paste);
  }
}

chrome.runtime.onMessage.addListener((message: unknown, sender, respond) => {
  if (
    sender.id !== chrome.runtime.id ||
    typeof message !== "object" ||
    message === null ||
    !("target" in message) ||
    message.target !== CLIPBOARD_TARGET ||
    !("value" in message) ||
    typeof message.value !== "string" ||
    !("clearAfterMs" in message) ||
    typeof message.clearAfterMs !== "number" ||
    !Number.isFinite(message.clearAfterMs) ||
    message.clearAfterMs <= 0
  ) {
    return;
  }
  const { value, clearAfterMs } = message;
  if (!writeText(value)) {
    respond(false);
    return;
  }
  clearTimeout(clearTimer);
  clearTimer = setTimeout(() => {
    clearTimer = undefined;
    const current = readText();
    if (current !== undefined && current !== value) {
      return;
    }
    if (!writeText("")) {
      console.error("Could not check or clear the clipboard.");
    }
  }, clearAfterMs);
  respond(true);
});
