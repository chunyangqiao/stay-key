import { serializeEntryFile } from "@stay-key/core";
import { watchClientActivity } from "@stay-key/ui/activity";
import { createInitialState } from "@stay-key/ui/client";
import {
  stayKeyClientEventSchema,
  stayKeyClientResponseSchema,
  stayKeyAppInfoSchema,
  pairDesktopResultSchema,
  unlockOutcomeSchema,
} from "@stay-key/ui/client-schema";

import { readEntryFile, writeEntryFile } from "./entry-file-client";

import type { ClientRequest } from "./client-messages";
import type { StayKeyClient, StayKeyState } from "@stay-key/ui/client";

export function createChromeStayKeyClient(): StayKeyClient {
  const manifest = chrome.runtime.getManifest();
  let state: StayKeyState = createInitialState({
    version: manifest.version_name ?? manifest.version,
    brandIconUrl: "/icon128.png",
    smallIconUrl: "/icon48.png",
    supportsCurrentSite: true,
    supportsShortcuts: true,
  });
  const listeners = new Set<() => void>();
  let revision = 0;

  function publish(next: StayKeyState, nextRevision: number) {
    if (nextRevision <= revision) {
      return;
    }
    revision = nextRevision;
    state = next;
    for (const listener of listeners) {
      listener();
    }
  }

  async function send(message: ClientRequest, publishResponse = true) {
    const response = stayKeyClientResponseSchema.parse(await chrome.runtime.sendMessage(message));
    if (!response.ok) {
      throw new Error(response.error);
    }
    if (publishResponse) {
      publish(response.state, response.revision);
    }
    return response.result;
  }

  async function isAuthorized(sessionId: string): Promise<boolean> {
    return (await send({ type: "is-authorized", sessionId }, false)) === true;
  }

  const onMessage = (message: unknown) => {
    const parsed = stayKeyClientEventSchema.safeParse(message);
    if (!parsed.success) {
      return;
    }
    publish(parsed.data.state, parsed.data.revision);
  };
  chrome.runtime.onMessage.addListener(onMessage);

  const refreshActiveHost = () => {
    void send({ type: "get-active-host" }).catch(() => undefined);
  };
  chrome.tabs.onActivated.addListener(refreshActiveHost);
  chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
    if (tab.active && (changeInfo.url || changeInfo.status === "complete")) {
      refreshActiveHost();
    }
  });

  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async hydrate() {
      await send({ type: "hydrate" });
    },
    async createVault() {
      throw new Error("请先在 Desktop 中创建保险库，再将扩展与 Desktop 配对。");
    },
    async unlockWithPin(pin) {
      const result = await send({ type: "unlock-pin", pin });
      return result ? unlockOutcomeSchema.parse(result) : { ok: false, reason: "stale-session" };
    },
    async unlockWithRecoveryAnswer(answer) {
      const result = await send({ type: "unlock-recovery", answer });
      return result ? unlockOutcomeSchema.parse(result) : { ok: false, reason: "stale-session" };
    },
    async lock() {
      await send({ type: "lock" });
    },
    async touchActivity() {
      return (await send({ type: "touch-activity" }, false)) === true;
    },
    async checkIdleLock() {
      return (await send({ type: "check-idle-lock" }, false)) === true;
    },
    watchActivity(listener) {
      const stopWatching = watchClientActivity(listener, window);
      const interval = window.setInterval(() => {
        void send({ type: "check-idle-lock" }, false).catch(() => undefined);
      }, 5_000);
      return () => {
        stopWatching();
        window.clearInterval(interval);
      };
    },
    async saveEntries(entries, sessionId, baseEntries) {
      return (await send({ type: "save-entries", entries, sessionId, baseEntries })) === true;
    },
    async updateSettings(partial) {
      return (await send({ type: "update-settings", partial })) === true;
    },
    async resetPin(pin) {
      return (await send({ type: "reset-pin", pin })) === true;
    },
    async updateRecoveryCredentials(question, answer) {
      return (await send({ type: "update-recovery", question, answer })) === true;
    },
    async pairDesktop(code) {
      const result = await send({ type: "pair-desktop", code });
      return result
        ? pairDesktopResultSchema.parse(result)
        : { ok: false, error: "service-unavailable" };
    },
    async refreshSync() {
      await send({ type: "refresh-sync" });
    },
    async refreshMigration() {
      await send({ type: "refresh-migration" });
    },
    async retryMigration() {
      await send({ type: "retry-migration" });
    },
    isAuthorized,
    async copyText(value) {
      await send({ type: "copy-text", value }, false);
    },
    async getActiveHost() {
      const host = await send({ type: "get-active-host" });
      return typeof host === "string" ? host : undefined;
    },
    async readEntryFile(sessionId) {
      if (!(await isAuthorized(sessionId))) {
        return undefined;
      }
      const contents = await readEntryFile();
      return (await isAuthorized(sessionId)) ? contents : undefined;
    },
    writeEntryFile(sessionId) {
      return writeEntryFile(
        serializeEntryFile(state.entries),
        () => isAuthorized(sessionId),
        window,
      );
    },
    async getAppInfo() {
      const info = await send({ type: "get-app-info" }, false);
      return info ? stayKeyAppInfoSchema.parse(info) : state.appInfo;
    },
    async getActionShortcut() {
      const shortcut = await send({ type: "get-action-shortcut" }, false);
      return typeof shortcut === "string" ? shortcut : undefined;
    },
    async openShortcutsPage() {
      return (await send({ type: "open-shortcuts" }, false)) === true;
    },
    async openExternalUrl(url) {
      await send({ type: "open-url", url }, false);
    },
  };
}
