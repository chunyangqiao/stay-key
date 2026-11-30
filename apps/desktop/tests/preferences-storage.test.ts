import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import { createPreferencesStorage, DEFAULT_DESKTOP_PREFERENCES } from "@/main/preferences-storage";

let userDataDir: string;
let preferencesFile: string;

beforeEach(async () => {
  userDataDir = await mkdtemp(path.join(tmpdir(), "stay-key-prefs-"));
  preferencesFile = path.join(userDataDir, "preferences.json");
});

afterEach(async () => {
  await rm(userDataDir, { recursive: true, force: true });
});

it("缺失或损坏的偏好文件回退到默认值", async () => {
  expect(await createPreferencesStorage(preferencesFile).read()).toEqual(
    DEFAULT_DESKTOP_PREFERENCES,
  );

  await writeFile(preferencesFile, "{ 不是 JSON", "utf8");
  expect(await createPreferencesStorage(preferencesFile).read()).toEqual(
    DEFAULT_DESKTOP_PREFERENCES,
  );

  await writeFile(preferencesFile, JSON.stringify({ listMaskEnabled: "yes" }), "utf8");
  expect(await createPreferencesStorage(preferencesFile).read()).toEqual(
    DEFAULT_DESKTOP_PREFERENCES,
  );
});

it("update 合并写入，重新打开后保留显示偏好、窗口状态与上次页面", async () => {
  const storage = createPreferencesStorage(preferencesFile);
  await storage.update({ listMaskEnabled: false });
  const bounds = { x: 10, y: 20, width: 500, height: 820 };
  await storage.update({ windowBounds: bounds, lastPage: "/settings" });

  expect(await createPreferencesStorage(preferencesFile).read()).toEqual({
    listMaskEnabled: false,
    currentSiteSegmentEnabled: true,
    windowBounds: bounds,
    lastPage: "/settings",
  });
  const raw: unknown = JSON.parse(await readFile(preferencesFile, "utf8"));
  expect(raw).not.toHaveProperty("idleLockMs");
  expect(raw).not.toHaveProperty("clipboardClearMs");
});

it("并发 update 不互相覆盖", async () => {
  const storage = createPreferencesStorage(preferencesFile);
  await Promise.all([
    storage.update({ listMaskEnabled: false }),
    storage.update({ lastPage: "/settings/about" }),
    storage.update({ windowBounds: { x: 1, y: 2, width: 480, height: 800 } }),
  ]);

  expect(await storage.read()).toEqual({
    listMaskEnabled: false,
    currentSiteSegmentEnabled: true,
    windowBounds: { x: 1, y: 2, width: 480, height: 800 },
    lastPage: "/settings/about",
  });
});
