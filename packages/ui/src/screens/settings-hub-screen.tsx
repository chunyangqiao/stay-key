import { ChevronRight, Moon, Sun } from "lucide-react";
import { useTheme } from "next-themes";
import { useNavigate } from "react-router";
import { toast } from "sonner";

import { AppHeader } from "../components/app-header";
import { Screen, ScreenBody, ScreenFooter, SectionLabel } from "../components/screen";
import { Button } from "../components/ui/button";
import { Switch } from "../components/ui/switch";
import { panelPaths } from "../paths";
import { idleLockOptionsMs } from "../settings-options";
import { useStayKeyClient, useStayKeyState } from "../state";
import { SettingsEntryFileSection } from "./settings-entry-file";
import { SettingsGroup, SettingsNavRow, SettingsStaticRow } from "./settings-shell";

import type { MigrationState, StayKeyClient } from "../client";

function migrationRowValue(migration: MigrationState): string {
  switch (migration.status) {
    case "required":
      return "未开始";
    case "pending":
      return "等待确认";
    case "failed":
      return "未完成";
    case "completed":
      return "已完成";
  }
}

export function SettingsHubScreen() {
  const navigate = useNavigate();
  const client = useStayKeyClient();
  const { settings, appInfo, pairing, migration } = useStayKeyState();
  const version = appInfo.version;
  const { resolvedTheme, setTheme, theme } = useTheme();
  const selectedTheme = theme ?? "system";

  const idleLockMs = settings.idleLockMs;
  const clipboardClearMs = settings.clipboardClearMs;
  const listMaskEnabled = settings.listMaskEnabled;
  const currentSiteSegmentEnabled = settings.currentSiteSegmentEnabled;

  const idleLabel =
    idleLockOptionsMs.find((option) => option.value === idleLockMs)?.label ??
    `${Math.round(idleLockMs / 60_000)} 分钟`;
  const clipboardSeconds = Math.round(clipboardClearMs / 1000);
  const isDark = resolvedTheme === "dark";

  const patchSettings = async (partial: Parameters<StayKeyClient["updateSettings"]>[0]) => {
    try {
      if (!(await client.updateSettings(partial))) {
        toast.message("保存失败");
      }
    } catch {
      toast.message("保存失败");
    }
  };

  return (
    <Screen>
      <AppHeader
        title="设置"
        onBack={() => void navigate(panelPaths.home)}
        actions={
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={isDark ? "切换为浅色" : "切换为深色"}
            onClick={() => setTheme(isDark ? "light" : "dark")}
          >
            {isDark ? <Sun /> : <Moon />}
          </Button>
        }
      />

      <ScreenBody className="px-4 py-5">
        <SectionLabel>安全与隐私</SectionLabel>
        <SettingsGroup className="mt-2">
          <SettingsNavRow
            label="空闲自动锁定"
            value={idleLabel.replace("（默认）", "")}
            onClick={() => void navigate(panelPaths.settingsSecurity)}
          />
          <SettingsStaticRow label="系统锁屏后锁定" value="(锁定状态, 无法关闭)" />
          <SettingsNavRow
            label="安全提示问题"
            onClick={() => void navigate(panelPaths.settingsRecovery)}
          />
          {client.resetVault ? (
            <SettingsNavRow
              label="重置保险库"
              onClick={() => void navigate(panelPaths.settingsReset)}
            />
          ) : null}
          {pairing ? (
            <SettingsNavRow
              label="已连接的设备"
              value={pairing.clients.length > 0 ? `${String(pairing.clients.length)} 台` : "未配对"}
              onClick={() => void navigate(panelPaths.settingsPairing)}
            />
          ) : migration ? (
            <SettingsNavRow
              label="迁移到 Desktop"
              value={migrationRowValue(migration)}
              onClick={() => void navigate(panelPaths.settingsPairing)}
            />
          ) : null}
        </SettingsGroup>

        <SectionLabel className="mt-6">使用体验</SectionLabel>
        <SettingsGroup className="mt-2">
          <div className="flex h-11 items-center justify-between gap-3 px-3">
            <span className="text-sm font-medium text-foreground">列表掩码</span>
            <Switch
              checked={listMaskEnabled}
              onCheckedChange={(checked) =>
                void patchSettings({ listMaskEnabled: checked === true })
              }
              aria-label="列表掩码"
            />
          </div>
          <div className="flex h-11 items-center justify-between gap-3 border-t border-border px-3">
            <span className="text-sm font-medium text-foreground">主题</span>
            <div className="flex items-center gap-1 rounded-lg bg-secondary p-1">
              {[
                { value: "light", label: "浅色" },
                { value: "dark", label: "深色" },
                { value: "system", label: "跟随系统" },
              ].map((option) => (
                <Button
                  key={option.value}
                  type="button"
                  variant="ghost"
                  size="xs"
                  className={
                    selectedTheme === option.value
                      ? "bg-segment-thumb text-foreground hover:bg-segment-thumb"
                      : "text-muted-foreground"
                  }
                  aria-pressed={selectedTheme === option.value}
                  onClick={() => setTheme(option.value)}
                >
                  {option.label}
                </Button>
              ))}
            </div>
          </div>
          {appInfo.supportsCurrentSite ? (
            <div className="flex h-11 items-center justify-between gap-3 border-t border-border px-3">
              <span className="text-sm font-medium text-foreground">当前站点块</span>
              <Switch
                checked={currentSiteSegmentEnabled}
                onCheckedChange={(checked) =>
                  void patchSettings({ currentSiteSegmentEnabled: checked === true })
                }
                aria-label="当前站点块"
              />
            </div>
          ) : null}
          <button
            type="button"
            className="flex h-11 w-full items-center justify-between gap-3 border-t border-border px-3 text-left transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            onClick={() => void navigate(panelPaths.settingsClipboard)}
          >
            <span className="text-sm font-medium text-foreground">复制后清除剪贴板</span>
            <span className="flex items-center gap-1 text-meta text-muted-foreground">
              {clipboardSeconds}秒
              <ChevronRight className="size-4" aria-hidden />
            </span>
          </button>
          {appInfo.supportsShortcuts ? (
            <SettingsNavRow
              label="快捷操作"
              onClick={() => void navigate(panelPaths.settingsShortcuts)}
            />
          ) : null}
        </SettingsGroup>

        <SettingsEntryFileSection />

        <SectionLabel className="mt-6">关于</SectionLabel>
        <SettingsGroup className="mt-2">
          <SettingsNavRow
            label="Stay Key"
            value={version}
            onClick={() => void navigate(panelPaths.settingsAbout)}
          />
        </SettingsGroup>
      </ScreenBody>

      <ScreenFooter className="justify-center border-t border-border px-4 py-3">
        <Button
          type="button"
          variant="outline"
          size="lg"
          className="w-full"
          onClick={() => void client.lock().catch(() => toast.message("无法清除解锁会话。"))}
        >
          立即锁定
        </Button>
      </ScreenFooter>
    </Screen>
  );
}
