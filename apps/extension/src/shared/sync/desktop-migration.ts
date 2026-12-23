import { vaultFingerprint } from "@stay-key/core";
import {
  MIGRATION_SOURCES,
  SYNC_RESET_AUTH_REVISION_HEADER,
  SYNC_RESET_REVISION_HEADER,
  SYNC_VAULT_RESET_HEADER,
  SYNC_PROTOCOL_VERSION,
  SYNC_PROTOCOL_VERSION_HEADER,
  parseSyncEnvelope,
  parseSyncMigrationStatusResponse,
  syncMigrationSubmissionSchema,
} from "@stay-key/protocol";
import { MIGRATION_FAILURE_REASONS } from "@stay-key/ui/client";
import { z } from "zod";

import { readJson } from "./response";
import {
  envelopeUrl,
  migrationStatusUrl,
  migrationUrl,
  DEFAULT_DESKTOP_SERVICE_URL,
} from "./service-url";

import type { DesktopCredential } from "./desktop-credential";
import type { PersistedVault } from "@stay-key/core";
import type { MigrationSource } from "@stay-key/protocol";
import type { MigrationFailureReason, MigrationState } from "@stay-key/ui/client";

const failureReasonSchema = z.enum(MIGRATION_FAILURE_REASONS);

const migrationRecordSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("pending"),
    migrationId: z.string().min(1),
    fingerprint: z.string().min(1),
  }),
  z.object({ status: z.literal("failed"), reason: failureReasonSchema }),
  z.object({ status: z.literal("completed"), source: z.enum(MIGRATION_SOURCES) }),
]);

export type DesktopMigrationRecord = z.infer<typeof migrationRecordSchema>;

export function parseDesktopMigrationRecord(value: unknown): DesktopMigrationRecord | undefined {
  const result = migrationRecordSchema.safeParse(value);
  return result.success ? result.data : undefined;
}

type DesktopMigrationPorts = {
  runExclusive?<T>(action: () => Promise<T>): Promise<T>;
  readCredential(): Promise<DesktopCredential | undefined>;
  readVault(): Promise<PersistedVault | undefined>;
  replaceVault(vault: PersistedVault, record: DesktopMigrationRecord): Promise<void>;
  readBackup(): Promise<PersistedVault | undefined>;
  writeBackup(vault: PersistedVault): Promise<void>;
  readRecord(): Promise<DesktopMigrationRecord | undefined>;
  writeRecord(record: DesktopMigrationRecord): Promise<void>;
  clearPendingCounters(): Promise<void>;
  onVaultReset?(state?: { syncRevision: number; authRevision: number }): Promise<void>;
  onVaultReplaced?(): Promise<void>;
  serviceUrl?: string;
  fetch?: typeof fetch;
};

export type DesktopMigration = {
  init(): Promise<void>;
  getState(): MigrationState | undefined;
  start(): Promise<void>;
  refresh(): Promise<void>;
  retry(): Promise<void>;
  subscribe(listener: () => void): () => void;
};

export function createDesktopMigration(ports: DesktopMigrationPorts): DesktopMigration {
  const request = ports.fetch ?? fetch;
  const serviceUrl = ports.serviceUrl ?? DEFAULT_DESKTOP_SERVICE_URL;
  const listeners = new Set<() => void>();
  let state: MigrationState | undefined;
  let record: DesktopMigrationRecord | undefined;
  let initializing: Promise<void> | undefined;

  function notify(): void {
    for (const listener of listeners) {
      listener();
    }
  }

  function setState(next: MigrationState | undefined): void {
    if (JSON.stringify(next) === JSON.stringify(state)) {
      return;
    }
    state = next;
    notify();
  }

  function setRecord(next: DesktopMigrationRecord): Promise<void> {
    record = next;
    return ports.writeRecord(next);
  }

  async function fail(reason: MigrationFailureReason): Promise<void> {
    await setRecord({ status: "failed", reason });
    setState({ status: "failed", reason });
  }

  async function credential(): Promise<DesktopCredential | undefined> {
    try {
      return await ports.readCredential();
    } catch {
      return undefined;
    }
  }

  async function recordFromStorage(): Promise<DesktopMigrationRecord | undefined> {
    try {
      return await ports.readRecord();
    } catch {
      return undefined;
    }
  }

  async function submit(): Promise<void> {
    const vault = await ports.readVault();
    if (vault === undefined) {
      setState(undefined);
      return;
    }
    if (record?.status === "completed") {
      setState({ status: "completed", source: record.source });
      return;
    }

    const granted = await credential();
    if (granted === undefined) {
      setState({ status: "required" });
      return;
    }

    let response: Response;
    try {
      response = await request(migrationUrl(serviceUrl), {
        method: "POST",
        headers: {
          authorization: `Bearer ${granted.token}`,
          [SYNC_PROTOCOL_VERSION_HEADER]: String(SYNC_PROTOCOL_VERSION),
          "content-type": "application/json",
        },
        body: JSON.stringify({
          protocolVersion: SYNC_PROTOCOL_VERSION,
          fingerprint: vaultFingerprint(vault),
          vault,
        }),
      });
    } catch {
      await fail("unavailable");
      return;
    }

    if (response.status === 202) {
      const submission = syncMigrationSubmissionSchema.safeParse(await readJson(response));
      if (!submission.success) {
        await fail("invalid");
        return;
      }
      await setRecord({
        status: "pending",
        migrationId: submission.data.migrationId,
        fingerprint: vaultFingerprint(vault),
      });
      setState({ status: "pending", migrationId: submission.data.migrationId });
      return;
    }

    await fail(submissionFailure(response.status));
  }

  async function complete(source: MigrationSource): Promise<void> {
    await ports.clearPendingCounters();
    await setRecord({ status: "completed", source });
    setState({ status: "completed", source });
  }

  async function applyCommitted(source: MigrationSource): Promise<boolean> {
    if (source === "extension") {
      const current = await ports.readVault();
      if (current === undefined) {
        return false;
      }
      if (record?.status !== "pending" || vaultFingerprint(current) !== record.fingerprint) {
        await submit();
        return true;
      }
      await complete("extension");
      return true;
    }

    const granted = await credential();
    if (granted === undefined) {
      return false;
    }

    let response: Response;
    try {
      response = await request(envelopeUrl(serviceUrl), {
        headers: {
          authorization: `Bearer ${granted.token}`,
          [SYNC_PROTOCOL_VERSION_HEADER]: String(SYNC_PROTOCOL_VERSION),
        },
      });
    } catch {
      return false;
    }
    if (response.status === 204 || response.headers.get(SYNC_VAULT_RESET_HEADER) === "true") {
      await ports.onVaultReset?.();
      record = { status: "failed", reason: "declined" };
      setState(record);
      return true;
    }
    if (response.status !== 200) {
      return false;
    }
    const resetRevisionHeader = response.headers.get(SYNC_RESET_REVISION_HEADER);
    if (resetRevisionHeader !== null) {
      const syncRevision = Number(resetRevisionHeader);
      const authHeader = response.headers.get(SYNC_RESET_AUTH_REVISION_HEADER);
      const authRevision = authHeader === null ? 0 : Number(authHeader);
      if (!Number.isInteger(syncRevision) || !Number.isInteger(authRevision)) {
        return false;
      }
      await ports.onVaultReset?.({ syncRevision, authRevision });
      record = { status: "failed", reason: "declined" };
      setState(record);
      return true;
    }
    const parsed = parseSyncEnvelope(await readJson(response));
    if (!parsed.ok) {
      return false;
    }

    const current = await ports.readVault();
    const backup = await ports.readBackup();
    if (current !== undefined && backup === undefined) {
      await ports.writeBackup(current);
    }
    const completed = { status: "completed", source: "desktop" } as const;
    await ports.replaceVault(parsed.envelope.vault, completed);
    record = completed;
    setState(completed);
    await ports.onVaultReplaced?.();
    return true;
  }

  async function poll(): Promise<void> {
    if (record?.status !== "pending") {
      return;
    }
    const granted = await credential();
    if (granted === undefined) {
      return;
    }

    let response: Response;
    try {
      response = await request(migrationStatusUrl(serviceUrl, record.migrationId), {
        headers: {
          authorization: `Bearer ${granted.token}`,
          [SYNC_PROTOCOL_VERSION_HEADER]: String(SYNC_PROTOCOL_VERSION),
        },
      });
    } catch {
      return;
    }

    if (response.status === 404 || response.status === 401) {
      await fail("invalid");
      return;
    }
    if (response.status !== 200) {
      return;
    }

    const status = parseSyncMigrationStatusResponse(await readJson(response));
    if (status === undefined) {
      await fail("invalid");
      return;
    }
    if (status.status === "cancelled") {
      await fail("cancelled");
      return;
    }
    if (status.status === "committed") {
      await applyCommitted(status.source);
    }
  }

  async function load(): Promise<void> {
    record = await recordFromStorage();
    const vault = await ports.readVault();
    if (vault === undefined) {
      setState(undefined);
      return;
    }

    if (record?.status === "completed") {
      setState({ status: "completed", source: record.source });
      return;
    }
    if (record?.status === "failed") {
      setState({ status: "failed", reason: record.reason });
      return;
    }

    const granted = await credential();
    if (granted === undefined) {
      setState(
        record?.status === "pending" ? pendingState(record.migrationId) : { status: "required" },
      );
      return;
    }
    if (record?.status === "pending") {
      setState(pendingState(record.migrationId));
      await poll();
      return;
    }
    await submit();
  }

  function init(): Promise<void> {
    initializing ??= runExclusive(load).catch(() => {
      initializing = undefined;
    });
    return initializing;
  }

  function runExclusive<T>(action: () => Promise<T>): Promise<T> {
    return ports.runExclusive ? ports.runExclusive(action) : action();
  }

  return {
    init,
    getState: () => state,
    start() {
      return runExclusive(async () => {
        record = await recordFromStorage();
        await submit();
      });
    },
    refresh() {
      return runExclusive(async () => {
        record = await recordFromStorage();
        if (record?.status === "failed") {
          setState({ status: "failed", reason: record.reason });
          return;
        }
        if (record?.status === "completed") {
          setState({ status: "completed", source: record.source });
          return;
        }
        if (record === undefined) {
          setState(undefined);
          return;
        }
        await poll();
      });
    },
    retry() {
      return runExclusive(async () => {
        record = await recordFromStorage();
        if (record?.status === "pending") {
          await poll();
          return;
        }
        await submit();
      });
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

function pendingState(migrationId: string): MigrationState {
  return { status: "pending", migrationId };
}

function submissionFailure(status: number): MigrationFailureReason {
  if (status === 409) {
    return "busy";
  }
  if (status === 426) {
    return "incompatible";
  }
  if (status === 400 || status === 401) {
    return "invalid";
  }
  return "unavailable";
}
