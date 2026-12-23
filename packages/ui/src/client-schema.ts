import { vaultEntrySchema, vaultSettingsSchema } from "@stay-key/core";
import { MIGRATION_SOURCES, syncConflictSchema } from "@stay-key/protocol";
import { z } from "zod";

import { MIGRATION_FAILURE_REASONS } from "./client";

export const stayKeyAppInfoSchema = z.object({
  version: z.string(),
  brandIconUrl: z.string(),
  smallIconUrl: z.string(),
  supportsCurrentSite: z.boolean(),
  supportsShortcuts: z.boolean(),
});

const pairingCodeSchema = z.object({
  value: z.string(),
  expiresAt: z.number(),
});

const pairedClientSummarySchema = z.object({
  clientId: z.string(),
  clientName: z.string(),
  pairedAt: z.number(),
  lastConnectedAt: z.number().optional(),
  lastSyncedAt: z.number().optional(),
  connected: z.boolean(),
  syncStatus: z.enum(["no-vault", "pending", "up-to-date"]),
});

const pairingStateSchema = z.object({
  serviceAvailable: z.boolean(),
  credentialStorageAvailable: z.boolean(),
  code: pairingCodeSchema.optional(),
  clients: z.array(pairedClientSummarySchema),
});

const migrationStateSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("required") }),
  z.object({
    status: z.literal("pending"),
    migrationId: z.string().min(1),
    clientName: z.string().optional(),
    receivedAt: z.number().optional(),
  }),
  z.object({
    status: z.literal("failed"),
    reason: z.enum(MIGRATION_FAILURE_REASONS),
  }),
  z.object({ status: z.literal("completed"), source: z.enum(MIGRATION_SOURCES) }),
]);

export const createPairingCodeResultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), code: pairingCodeSchema }),
  z.object({ ok: z.literal(false), error: z.object({ code: z.literal("pairing-unavailable") }) }),
]);

export const pairDesktopResultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true) }).strict(),
  z
    .object({
      ok: z.literal(false),
      error: z.enum([
        "invalid-code",
        "expired-code",
        "used-code",
        "invalid-request",
        "unavailable",
        "service-unavailable",
      ]),
    })
    .strict(),
]);

export const unlockOutcomeSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true) }).strict(),
  z
    .object({
      ok: z.literal(false),
      reason: z.enum(["wrong-secret", "cooldown", "missing-vault", "stale-session"]),
      remainingAttempts: z.number().optional(),
      cooldownUntil: z.number().optional(),
    })
    .strict(),
]);

const clientResultSchema = z.union([
  unlockOutcomeSchema,
  createPairingCodeResultSchema,
  pairDesktopResultSchema,
  z.boolean(),
  z.string(),
  stayKeyAppInfoSchema,
  z.undefined(),
]);

const stayKeyStateSchema = z.object({
  hydrated: z.boolean(),
  hasVault: z.boolean(),
  unlocked: z.boolean(),
  migrationAuthorized: z.boolean(),
  sessionId: z.string().optional(),
  lockReason: z.enum(["user", "idle", "system"]).optional(),
  activeHost: z.string().optional(),
  entries: z.array(vaultEntrySchema),
  settings: vaultSettingsSchema.required(),
  recoveryQuestion: z.string().optional(),
  pinCooldownUntil: z.number().optional(),
  recoveryCooldownUntil: z.number().optional(),
  sync: z.object({
    status: z.enum(["local-only", "unpaired", "connecting", "connected", "disconnected"]),
    readOnly: z.boolean().optional(),
    cachedAt: z.number().optional(),
    conflict: syncConflictSchema.optional(),
    incompatible: z.boolean().optional(),
  }),
  pairing: pairingStateSchema.optional(),
  migration: migrationStateSchema.optional(),
  appInfo: stayKeyAppInfoSchema,
});

export const stayKeyClientResponseSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    state: stayKeyStateSchema,
    result: clientResultSchema.optional(),
    revision: z.number(),
  }),
  z.object({ ok: z.literal(false), error: z.string() }),
]);

export const stayKeyClientEventSchema = z.object({
  type: z.literal("state"),
  channel: z.literal("stay-key:client"),
  state: stayKeyStateSchema,
  revision: z.number(),
});
