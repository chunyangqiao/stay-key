import {
  createInitialState,
  type StayKeyClient,
  type StayKeyState,
  type UnlockOutcome,
} from "@stay-key/ui/client";
import {
  createPairingCodeResultSchema,
  stayKeyAppInfoSchema,
  stayKeyClientEventSchema,
  stayKeyClientResponseSchema,
  unlockOutcomeSchema,
} from "@stay-key/ui/client-schema";

import type { ClientRequest, ClientResult, StayKeyBridge } from "@/shared/client-messages";
import type { CreatePairingCodeResult } from "@stay-key/ui/client";

export function createDesktopStayKeyClient(bridge: StayKeyBridge): StayKeyClient {
  let state: StayKeyState = createInitialState({
    version: "",
    brandIconUrl: "",
    smallIconUrl: "",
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

  async function send<T extends ClientResult>(
    request: ClientRequest,
    publishResponse = true,
  ): Promise<T | undefined> {
    const response = stayKeyClientResponseSchema.parse(await bridge.request(request));
    if (!response.ok) {
      throw new Error(response.error);
    }
    if (publishResponse) {
      publish(response.state, response.revision);
    }
    return response.result as T | undefined;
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
      return () => listeners.delete(listener);
    },
    async hydrate() {
      await send({ type: "hydrate" });
    },
    async createVault(input) {
      await send({ type: "create-vault", input });
    },
    async unlockWithPin(pin) {
      const result = await send<UnlockOutcome>({ type: "unlock-pin", pin });
      return result ? unlockOutcomeSchema.parse(result) : { ok: false, reason: "stale-session" };
    },
    async unlockWithRecoveryAnswer(answer) {
      const result = await send<UnlockOutcome>({ type: "unlock-recovery", answer });
      return result ? unlockOutcomeSchema.parse(result) : { ok: false, reason: "stale-session" };
    },
    async lock() {
      await send({ type: "lock" });
    },
    async touchActivity() {
      return (await send<boolean>({ type: "touch-activity" }, false)) === true;
    },
    async checkIdleLock() {
      return (await send<boolean>({ type: "check-idle-lock" }, false)) === true;
    },
    watchActivity(listener) {
      const events = ["pointerdown", "keydown", "scroll", "input"] as const;
      let lastActivityAt = 0;
      const onActivity = () => {
        const now = Date.now();
        if (now - lastActivityAt < 1_000) {
          return;
        }
        lastActivityAt = now;
        listener();
      };
      for (const event of events) {
        window.addEventListener(event, onActivity, { passive: true });
      }
      return () => {
        for (const event of events) {
          window.removeEventListener(event, onActivity);
        }
      };
    },
    async saveEntries(entries, sessionId, baseEntries) {
      return (
        (await send<boolean>({ type: "save-entries", entries, sessionId, baseEntries })) === true
      );
    },
    async updateSettings(partial) {
      return (await send<boolean>({ type: "update-settings", partial })) === true;
    },
    async resetPin(pin) {
      return (await send<boolean>({ type: "reset-pin", pin })) === true;
    },
    async resetVault(sessionId) {
      return (await send<boolean>({ type: "reset-vault", sessionId })) === true;
    },
    async updateRecoveryCredentials(question, answer) {
      return (await send<boolean>({ type: "update-recovery", question, answer })) === true;
    },
    async createPairingCode() {
      const result = await send<CreatePairingCodeResult>({ type: "create-pairing-code" });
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
      return (await send<boolean>({ type: "resolve-migration", decision })) === true;
    },
    async isAuthorized(sessionId) {
      return (await send<boolean>({ type: "is-authorized", sessionId }, false)) === true;
    },
    async copyText(value) {
      await send({ type: "copy-text", value }, false);
    },
    async getActiveHost() {
      const host = await send<string>({ type: "get-active-host" });
      return typeof host === "string" ? host : undefined;
    },
    async readEntryFile(sessionId) {
      return send<string>({ type: "read-entry-file", sessionId }, false);
    },
    async writeEntryFile(sessionId) {
      return (await send<boolean>({ type: "write-entry-file", sessionId }, false)) === true;
    },
    async getAppInfo() {
      const info = await send({ type: "get-app-info" }, false);
      return info ? stayKeyAppInfoSchema.parse(info) : state.appInfo;
    },
    async getActionShortcut() {
      const shortcut = await send<string>({ type: "get-action-shortcut" }, false);
      return typeof shortcut === "string" ? shortcut : undefined;
    },
    async openShortcutsPage() {
      return (await send<boolean>({ type: "open-shortcuts" }, false)) === true;
    },
    async openExternalUrl(url) {
      await send({ type: "open-url", url }, false);
    },
  };
}
