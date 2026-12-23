import type {
  CreatePairingCodeResult,
  MigrationDecision,
  StayKeyAppInfo,
  StayKeyClient,
  StayKeyState,
  UnlockOutcome,
} from "@stay-key/ui/client";

export const CLIENT_REQUEST_CHANNEL = "stay-key:client-request";
export const CLIENT_EVENT_CHANNEL = "stay-key:client-event";
// The shared event schema discriminates on this payload channel, not on the IPC channel name.
export const CLIENT_MESSAGE_CHANNEL = "stay-key:client";

export type ClientRequest =
  | { type: "hydrate" }
  | { type: "create-vault"; input: Parameters<StayKeyClient["createVault"]>[0] }
  | { type: "unlock-pin"; pin: string }
  | { type: "unlock-recovery"; answer: string }
  | { type: "lock" }
  | { type: "touch-activity" }
  | { type: "check-idle-lock" }
  | {
      type: "save-entries";
      entries: Parameters<StayKeyClient["saveEntries"]>[0];
      sessionId: string;
      baseEntries?: Parameters<StayKeyClient["saveEntries"]>[2];
    }
  | { type: "update-settings"; partial: Parameters<StayKeyClient["updateSettings"]>[0] }
  | { type: "reset-pin"; pin: string }
  | { type: "reset-vault"; sessionId: string }
  | { type: "update-recovery"; question: string; answer: string }
  | { type: "authorize-migration" }
  | { type: "create-pairing-code" }
  | { type: "rename-paired-client"; clientId: string; clientName: string; sessionId: string }
  | { type: "revoke-paired-client"; clientId: string; sessionId: string }
  | { type: "resolve-migration"; decision: MigrationDecision }
  | { type: "is-authorized"; sessionId: string }
  | { type: "read-entry-file"; sessionId: string }
  | { type: "write-entry-file"; sessionId: string }
  | { type: "copy-text"; value: string }
  | { type: "get-active-host" }
  | { type: "get-app-info" }
  | { type: "get-last-page" }
  | { type: "save-last-page"; path: string }
  | { type: "get-action-shortcut" }
  | { type: "open-shortcuts" }
  | { type: "open-url"; url: string };

export type ClientResult =
  | UnlockOutcome
  | CreatePairingCodeResult
  | boolean
  | string
  | StayKeyAppInfo
  | undefined;

export type ClientResponse =
  | { ok: true; state: StayKeyState; result?: ClientResult; revision: number }
  | { ok: false; error: string };

export type ClientEvent = {
  type: "state";
  channel: typeof CLIENT_MESSAGE_CHANNEL;
  revision: number;
  state: StayKeyState;
};

export type StayKeyBridge = {
  request(request: ClientRequest): Promise<ClientResponse>;
  onState(listener: (payload: unknown) => void): () => void;
};
