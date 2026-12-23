import { watchClientActivity } from "@stay-key/ui/activity";
import { createInitialState } from "@stay-key/ui/client";
import {
  createPairingCodeResultSchema,
  stayKeyAppInfoSchema,
  stayKeyClientEventSchema,
  stayKeyClientResponseSchema,
  unlockOutcomeSchema,
} from "@stay-key/ui/client-schema";

import type { ClientRequest, StayKeyBridge } from "@/shared/client-messages";
import type { StayKeyClient, StayKeyState } from "@stay-key/ui/client";

export function createDesktopStayKeyClient(bridge: StayKeyBridge): StayKeyClient {
  let state: StayKeyState = createInitialState({
    version: "",
    brandIconUrl: "",
    smallIconUrl: "",
    supportsCurrentSite: false,
    supportsShortcuts: false,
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

  async function send(request: ClientRequest, publishResponse = true) {
    const response = stayKeyClientResponseSchema.parse(await bridge.request(request));
    if (!response.ok) {
      throw new Error(response.error);
    }
    if (publishResponse) {
      publish(response.state, response.revision);
    }
    return response.result;
  }

  bridge.onState((payload) => {
    const parsed = stayKeyClientEventSchema.safeParse(payload);
    if (parsed.success) {
      publish(parsed.data.state, parsed.data.revision);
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
    async createVault(input) {
      await send({ type: "create-vault", input });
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
      return watchClientActivity(listener, window);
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
    async resetVault(sessionId) {
      return (await send({ type: "reset-vault", sessionId })) === true;
    },
    async updateRecoveryCredentials(question, answer) {
      return (await send({ type: "update-recovery", question, answer })) === true;
    },
    async authorizeMigration() {
      await send({ type: "authorize-migration" });
    },
    async createPairingCode() {
      const result = await send({ type: "create-pairing-code" });
      if (!result) {
        throw new Error("无法生成配对码");
      }
      return createPairingCodeResultSchema.parse(result);
    },
    async renamePairedClient(clientId, clientName, sessionId) {
      await send({ type: "rename-paired-client", clientId, clientName, sessionId });
    },
    async revokePairedClient(clientId, sessionId) {
      await send({ type: "revoke-paired-client", clientId, sessionId });
    },
    async resolveMigration(decision) {
      return (await send({ type: "resolve-migration", decision })) === true;
    },
    async isAuthorized(sessionId) {
      return (await send({ type: "is-authorized", sessionId }, false)) === true;
    },
    async copyText(value) {
      await send({ type: "copy-text", value }, false);
    },
    async getActiveHost() {
      const host = await send({ type: "get-active-host" });
      return typeof host === "string" ? host : undefined;
    },
    async readEntryFile(sessionId) {
      const contents = await send({ type: "read-entry-file", sessionId }, false);
      return typeof contents === "string" ? contents : undefined;
    },
    async writeEntryFile(sessionId) {
      return (await send({ type: "write-entry-file", sessionId }, false)) === true;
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
