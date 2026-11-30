import { watchChromeSystemLock } from "@/shared/session/session-persistence";
import { chromeDesktopConnection } from "@/shared/sync/chrome-desktop-connection";

import { checkVaultIdleLock, lockVault, registerVaultMessages } from "./messages";

registerVaultMessages();

const IDLE_ALARM = "stay-key.idle-lock";

chrome.runtime.onInstalled.addListener(() => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  void ensureIdleAlarm();
});

void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
void ensureIdleAlarm();

async function ensureIdleAlarm(): Promise<void> {
  await chrome.alarms.create(IDLE_ALARM, { periodInMinutes: 0.5 });
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== IDLE_ALARM) {
    return;
  }
  void checkVaultIdleLock().catch(reportLockFailure);
  void chromeDesktopConnection.ensureConnected();
});

watchChromeSystemLock(() => {
  void lockVault("system").catch(reportLockFailure);
});

function reportLockFailure(): void {
  console.error("Could not clear the unlocked vault session.");
}
