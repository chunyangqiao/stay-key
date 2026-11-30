import { DEFAULT_CLIPBOARD_CLEAR_MS, DEFAULT_IDLE_LOCK_MS } from "@stay-key/core";

import type { VaultSettings } from "@stay-key/core";

export const idleLockOptionsMs = [
  { value: 1 * 60 * 1000, label: "1 分钟" },
  { value: DEFAULT_IDLE_LOCK_MS, label: "2 分钟（默认）" },
  { value: 5 * 60 * 1000, label: "5 分钟" },
  { value: 15 * 60 * 1000, label: "15 分钟" },
  { value: 30 * 60 * 1000, label: "30 分钟" },
] as const;

export const clipboardClearOptionsMs = [
  { value: 15 * 1000, label: "15 秒" },
  { value: DEFAULT_CLIPBOARD_CLEAR_MS, label: "30 秒（默认）" },
  { value: 60 * 1000, label: "60 秒" },
] as const;

export const themeOptions = [
  { value: "light", label: "浅色" },
  { value: "dark", label: "深色" },
  { value: "system", label: "跟随系统" },
] as const;

export type ThemePreference = (typeof themeOptions)[number]["value"];

export type DisplaySettings = Partial<
  Pick<VaultSettings, "listMaskEnabled" | "currentSiteSegmentEnabled">
>;

/** Throws on unsupported durations; display preferences stay client-local and never enter the vault. */
export function partitionSettingsUpdate(partial: Partial<VaultSettings>): {
  security: Partial<VaultSettings>;
  display: DisplaySettings;
} {
  const { idleLockMs, clipboardClearMs, listMaskEnabled, currentSiteSegmentEnabled } = partial;
  if (
    idleLockMs !== undefined &&
    !idleLockOptionsMs.some((option) => option.value === idleLockMs)
  ) {
    throw new Error("不支持的空闲锁定时长");
  }
  if (
    clipboardClearMs !== undefined &&
    !clipboardClearOptionsMs.some((option) => option.value === clipboardClearMs)
  ) {
    throw new Error("不支持的剪贴板清除时长");
  }
  const security: Partial<VaultSettings> = {};
  if (idleLockMs !== undefined) {
    security.idleLockMs = idleLockMs;
  }
  if (clipboardClearMs !== undefined) {
    security.clipboardClearMs = clipboardClearMs;
  }
  const display: DisplaySettings = {};
  if (listMaskEnabled !== undefined) {
    display.listMaskEnabled = listMaskEnabled;
  }
  if (currentSiteSegmentEnabled !== undefined) {
    display.currentSiteSegmentEnabled = currentSiteSegmentEnabled;
  }
  return { security, display };
}

/** Placeholder until Product provides a real Issues URL. */
export const GITHUB_ISSUES_URL: string | undefined =
  "https://github.com/chunyangqiao/stay-key/issues";
