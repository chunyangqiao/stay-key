import { vaultEntrySchema, vaultSettingsSchema } from "@stay-key/core";
import { z } from "zod";

export const stayKeyAppInfoSchema = z.object({
  version: z.string(),
  brandIconUrl: z.string(),
  smallIconUrl: z.string(),
});

const pairingCodeSchema = z.object({
  value: z.string(),
  expiresAt: z.number(),
});

const pairedClientSummarySchema = z.object({
  clientId: z.string(),
  clientName: z.string(),
  pairedAt: z.number(),
});

const pairingStateSchema = z.object({
  serviceAvailable: z.boolean(),
  credentialStorageAvailable: z.boolean(),
  code: pairingCodeSchema.optional(),
  clients: z.array(pairedClientSummarySchema),
});

export const createPairingCodeResultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), code: pairingCodeSchema }),
  z.object({ ok: z.literal(false), error: z.object({ code: z.literal("pairing-unavailable") }) }),
]);

export const pairDesktopResultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true) }),
  z.object({
    ok: z.literal(false),
    error: z.enum([
      "invalid-code",
      "expired-code",
      "used-code",
      "invalid-request",
      "unavailable",
      "service-unavailable",
    ]),
  }),
]);

export const unlockOutcomeSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true) }),
  z.object({
    ok: z.literal(false),
    reason: z.enum(["wrong-secret", "cooldown", "missing-vault", "stale-session"]),
    remainingAttempts: z.number().optional(),
    cooldownUntil: z.number().optional(),
  }),
]);

export const stayKeyStateSchema = z.object({
  hydrated: z.boolean(),
  hasVault: z.boolean(),
  unlocked: z.boolean(),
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
  }),
  pairing: pairingStateSchema.optional(),
  appInfo: stayKeyAppInfoSchema,
});

export const stayKeyClientResponseSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    state: stayKeyStateSchema,
    result: z.unknown().optional(),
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
