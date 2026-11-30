import { z } from "zod";

export const PAIRING_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const PAIRING_CODE_LENGTH = 8;
export const PAIRING_CODE_TTL_MS = 5 * 60_000;

const pairingCodePattern = new RegExp(`^[${PAIRING_CODE_ALPHABET}]{${PAIRING_CODE_LENGTH}}$`);

export function normalizePairingCode(value: string): string {
  return value.trim().toUpperCase().replace(/[\s-]/g, "");
}

export function isPairingCode(value: string): boolean {
  return pairingCodePattern.test(value);
}

export const syncPairingRequestSchema = z
  .object({
    code: z.string().min(1).max(64),
    clientName: z.string().trim().min(1).max(64).optional(),
  })
  .strict();

export type SyncPairingRequest = z.infer<typeof syncPairingRequestSchema>;

export type SyncPairingResult = {
  clientId: string;
  clientName: string;
  token: string;
  pairedAt: number;
};

export const syncPairingResultSchema = z
  .object({
    clientId: z.string().min(1),
    clientName: z.string().min(1),
    token: z.string().min(1),
    pairedAt: z.number().int().nonnegative(),
  })
  .strict();
