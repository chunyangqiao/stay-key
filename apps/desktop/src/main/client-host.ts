import { vaultEntrySchema, vaultSettingsSchema } from "@stay-key/core";
import { createInitialState } from "@stay-key/ui/client";
import { z } from "zod";

import type { StayKeyAppInfo, StayKeyState } from "@stay-key/ui/client";
import type { ClientRequest, ClientResponse, ClientResult } from "@/shared/client-messages";

const requestSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("hydrate") }),
  z.object({
    type: z.literal("create-vault"),
    input: z.object({
      pin: z.string(),
      recoveryQuestion: z.string(),
      recoveryAnswer: z.string(),
    }),
  }),
  z.object({ type: z.literal("unlock-pin"), pin: z.string() }),
  z.object({ type: z.literal("unlock-recovery"), answer: z.string() }),
  z.object({ type: z.literal("lock") }),
  z.object({ type: z.literal("touch-activity") }),
  z.object({ type: z.literal("check-idle-lock") }),
  z.object({
    type: z.literal("save-entries"),
    entries: z.array(vaultEntrySchema),
    sessionId: z.string(),
  }),
  z.object({ type: z.literal("update-settings"), partial: vaultSettingsSchema.partial() }),
  z.object({ type: z.literal("reset-pin"), pin: z.string() }),
  z.object({ type: z.literal("update-recovery"), question: z.string(), answer: z.string() }),
  z.object({ type: z.literal("is-authorized"), sessionId: z.string() }),
  z.object({ type: z.literal("copy-text"), value: z.string() }),
  z.object({ type: z.literal("get-active-host") }),
  z.object({ type: z.literal("get-app-info") }),
  z.object({ type: z.literal("get-action-shortcut") }),
  z.object({ type: z.literal("open-shortcuts") }),
  z.object({ type: z.literal("open-url"), url: z.string() }),
]);

const VAULT_UNAVAILABLE = "Desktop 保险库尚未接入。";
const CLIPBOARD_UNAVAILABLE = "Desktop 剪贴板尚未接入。";

function externalUrl(value: string): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return undefined;
  }
  return url.href;
}

export type ClientHostPorts = {
  getAppInfo(): StayKeyAppInfo;
  openExternalUrl(url: string): Promise<void>;
};

export type ClientHost = {
  handle(payload: unknown): Promise<ClientResponse>;
};

export function createClientHost(ports: ClientHostPorts): ClientHost {
  let state: StayKeyState = createInitialState(ports.getAppInfo());
  let revision = 0;

  async function dispatch(request: ClientRequest): Promise<ClientResult> {
    switch (request.type) {
      case "hydrate":
        // No vault storage is wired up yet, so an empty vault is the truthful hydrated state.
        state = { ...state, hydrated: true };
        return undefined;
      case "get-app-info":
        return ports.getAppInfo();
      case "get-active-host":
      case "get-action-shortcut":
        return undefined;
      case "open-shortcuts":
        return false;
      case "open-url": {
        const url = externalUrl(request.url);
        if (url === undefined) {
          throw new Error("只能打开 http 或 https 链接");
        }
        await ports.openExternalUrl(url);
        return undefined;
      }
      case "lock":
        return undefined;
      case "touch-activity":
      case "check-idle-lock":
      case "is-authorized":
        return false;
      case "create-vault":
      case "unlock-pin":
      case "unlock-recovery":
      case "save-entries":
      case "update-settings":
      case "reset-pin":
      case "update-recovery":
        throw new Error(VAULT_UNAVAILABLE);
      case "copy-text":
        throw new Error(CLIPBOARD_UNAVAILABLE);
    }
  }

  return {
    async handle(payload) {
      const parsed = requestSchema.safeParse(payload);
      if (!parsed.success) {
        return { ok: false, error: "请求格式不正确" };
      }
      try {
        const result = await dispatch(parsed.data);
        revision += 1;
        state = { ...state, appInfo: ports.getAppInfo() };
        return { ok: true, state, result, revision };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : "操作失败" };
      }
    },
  };
}
