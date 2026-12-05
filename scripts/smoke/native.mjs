import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { clickButton, delay, evaluate, waitFor, waitForText } from "./browser.mjs";

const CLEAR_DELAY_MS = 15_000;
const CLIPBOARD_REPLACEMENT = "unrelated smoke clipboard text";

export function unlockKeyring() {
  execFileSync("gnome-keyring-daemon", ["--unlock", "--components=secrets"], {
    input: "stay-key-disposable-smoke\n",
    stdio: ["pipe", "ignore", "inherit"],
    timeout: 5_000,
  });
  execFileSync(
    "gdbus",
    [
      "call",
      "--session",
      "--dest",
      "org.freedesktop.secrets",
      "--object-path",
      "/org/freedesktop/secrets",
      "--method",
      "org.freedesktop.Secret.Service.SetAlias",
      "default",
      "/org/freedesktop/secrets/collection/login",
    ],
    { stdio: "ignore", timeout: 5_000 },
  );
}

function readClipboard() {
  try {
    return execFileSync("xclip", ["-out", "-selection", "clipboard"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 2_000,
    });
  } catch (error) {
    if (
      error.status === 1 &&
      String(error.stderr).includes("target") &&
      String(error.stderr).includes("not available")
    ) {
      return "";
    }
    throw error;
  }
}

export async function checkClipboard(page, entry, closeAndReopen) {
  await page.send("Page.bringToFront");
  await clickButton(page, entry.host);
  await clickButton(page, "复制账号");
  await waitFor("the actual copied account", () => readClipboard() === entry.username, 5_000);
  const copiedAt = Date.now();
  await clickButton(page, "复制密码");
  await waitFor("the actual copied password", () => readClipboard() === entry.password, 5_000);
  const reopen = await closeAndReopen?.();
  await waitFor("the clipboard to clear", () => readClipboard() === "", CLEAR_DELAY_MS + 5_000);
  assert(
    Date.now() - copiedAt >= CLEAR_DELAY_MS - 500,
    "The clipboard cleared before the selected delay.",
  );

  if (reopen) {
    page = await reopen();
    await clickButton(page, entry.host);
  }
  await clickButton(page, "复制密码");
  await waitFor(
    "the copied password before replacement",
    () => readClipboard() === entry.password,
    5_000,
  );
  execFileSync("xclip", ["-in", "-selection", "clipboard"], {
    input: CLIPBOARD_REPLACEMENT,
    stdio: ["pipe", "ignore", "inherit"],
    timeout: 5_000,
  });
  await delay(CLEAR_DELAY_MS + 1_000);
  assert(readClipboard() === CLIPBOARD_REPLACEMENT, "Auto-clear erased a newer clipboard value.");
  return page;
}

function xdotool(...args) {
  return execFileSync("xdotool", args, { encoding: "utf8", timeout: 5_000 });
}

function findDialog(title) {
  try {
    return xdotool("search", "--onlyvisible", "--name", title).trim().split("\n").at(-1);
  } catch (error) {
    if (error.status === 1) {
      return undefined;
    }
    throw error;
  }
}

async function useDialog(title, filePath, mode) {
  const dialog = await waitFor(`native ${mode} dialog`, () => findDialog(title));
  xdotool("windowfocus", "--sync", dialog);
  if (filePath === undefined) {
    xdotool("key", "--clearmodifiers", "Escape");
  } else {
    if (mode === "save") {
      xdotool("key", "--clearmodifiers", "alt+Home");
    }
    xdotool("key", "--clearmodifiers", mode === "open" ? "ctrl+l" : "alt+n");
    xdotool("key", "--clearmodifiers", "ctrl+a");
    xdotool("type", "--clearmodifiers", "--", mode === "save" ? path.basename(filePath) : filePath);
    xdotool("key", "--clearmodifiers", mode === "save" ? "alt+s" : "alt+o");
  }
  await waitFor(`native ${mode} dialog to close`, () => !findDialog(title));
}

export async function checkEntryFiles(page, { open, save }, directory, entry, imported) {
  await page.send("Page.bringToFront");
  await clickButton(page, "设置");
  await clickButton(page, "导出条目");
  await waitForText(page, "导出的文件包含明文密码");
  assert(!findDialog(save), "The native Save dialog appeared before the plaintext warning.");

  const exportedPath = path.join(directory, `${imported.host}-export.json`);
  await clickButton(page, "继续导出");
  await useDialog(save, exportedPath, "save");
  const exported = await waitFor("the exported entry file", async () => {
    try {
      return JSON.parse(await readFile(exportedPath, "utf8"));
    } catch (error) {
      if (error.code === "ENOENT" || error instanceof SyntaxError) {
        return undefined;
      }
      throw error;
    }
  });
  assert.equal(exported.version, 1);
  assert(
    exported.entries.some(
      ({ host, username, password }) =>
        host === entry.host && username === entry.username && password === entry.password,
    ),
    "Exported file did not contain the expected synthetic entry.",
  );

  await clickButton(page, "导入条目");
  await useDialog(open, undefined, "open");
  await waitFor("the settings screen after Cancel", () =>
    evaluate(page, `document.querySelector("h1")?.innerText === "设置"`),
  );

  const inputPath = path.join(directory, `${imported.host}-import.json`);
  await writeFile(
    inputPath,
    JSON.stringify({ version: 1, entries: [...exported.entries, imported] }),
  );
  await clickButton(page, "导入条目");
  await useDialog(open, inputPath, "open");
  await waitForText(page, `将新增 1 条条目，跳过 ${exported.entries.length} 条`);
  await clickButton(page, "导入");
  await waitForText(page, `已新增 1 条，跳过 ${exported.entries.length} 条`);
  await clickButton(page, "返回");
  await waitForText(page, imported.host);
}
