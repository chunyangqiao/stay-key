import type { SyncStatus } from "./client";

export const panelPaths = {
  connect: "/connect",
  welcome: "/welcome",
  setupPin: "/setup/pin",
  setupRecovery: "/setup/recovery",
  unlock: "/unlock",
  recover: "/unlock/recover",
  reset: "/unlock/reset",
  home: "/",
  settings: "/settings",
  settingsSecurity: "/settings/security",
  settingsClipboard: "/settings/clipboard",
  settingsShortcuts: "/settings/shortcuts",
  settingsAbout: "/settings/about",
  settingsRecovery: "/settings/recovery",
  settingsReset: "/settings/reset",
  settingsPairing: "/settings/pairing",
} as const;

export type SessionRegion = "connect" | "setup" | "locked" | "app";

let stagedAppPath: string | undefined;

export function sessionRegion(
  sync: SyncStatus,
  hasVault: boolean,
  unlocked: boolean,
  completedMigration = false,
): SessionRegion {
  if (sync === "unpaired" && !completedMigration) {
    return "connect";
  }
  if (!hasVault && sync !== "local-only") {
    return "connect";
  }
  if (!hasVault) {
    return "setup";
  }
  if (!unlocked) {
    return "locked";
  }
  return "app";
}

export function regionHomePath(region: SessionRegion): string {
  if (region === "connect") {
    return panelPaths.connect;
  }
  if (region === "setup") {
    return panelPaths.welcome;
  }
  if (region === "locked") {
    return panelPaths.unlock;
  }
  return stagedAppPath ?? panelPaths.home;
}

export function entryPathForRegion(region: SessionRegion): string {
  if (region !== "app") {
    stagedAppPath = undefined;
  }
  return regionHomePath(region);
}

export function stageAppPath(path: string): void {
  stagedAppPath = path;
}

export function stageDefaultAppPath(path: string): void {
  stagedAppPath ??= path;
}

export function clearStagedAppPath(): void {
  stagedAppPath = undefined;
}
