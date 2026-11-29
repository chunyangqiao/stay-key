import { chromeVaultSession, watchChromeSystemLock } from "@/shared/session/session-persistence";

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
  void chromeVaultSession.checkIdleLock().catch(reportLockFailure);
});

watchChromeSystemLock(() => {
  void chromeVaultSession.lock().catch(reportLockFailure);
});

function reportLockFailure(): void {
  console.error("Could not clear the unlocked vault session.");
}
