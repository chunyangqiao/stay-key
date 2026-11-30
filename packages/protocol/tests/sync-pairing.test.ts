import { describe, expect, it } from "vitest";

import {
  isPairingCode,
  normalizePairingCode,
  parsePairingError,
  syncPairingRequestSchema,
  syncPairingResultSchema,
} from "../src";

describe("pairing code presentation", () => {
  it("normalizes user input", () => {
    expect(normalizePairingCode(" abcd-2345 ")).toBe("ABCD2345");
    expect(normalizePairingCode("ABCD 2345")).toBe("ABCD2345");
  });

  it("accepts only the unambiguous pairing alphabet", () => {
    expect(isPairingCode("ABCD2345")).toBe(true);
    expect(isPairingCode("abcd2345")).toBe(false);
    expect(isPairingCode("ABCDI234")).toBe(false);
    expect(isPairingCode("ABCDO234")).toBe(false);
    expect(isPairingCode("ABCD0234")).toBe(false);
    expect(isPairingCode("123456")).toBe(false);
  });
});

describe("pairing payloads", () => {
  it("accepts a pairing request with an optional client name", () => {
    expect(syncPairingRequestSchema.safeParse({ code: "ABCD-2345" }).success).toBe(true);
    expect(
      syncPairingRequestSchema.safeParse({ code: "ABCD-2345", clientName: "工作资料" }),
    ).toMatchObject({ success: true, data: { clientName: "工作资料" } });
  });

  it("rejects PINs, recovery answers, and other unknown request fields", () => {
    expect(syncPairingRequestSchema.safeParse({ code: "ABCD2345", pin: "123456" }).success).toBe(
      false,
    );
    expect(
      syncPairingRequestSchema.safeParse({ code: "ABCD2345", recoveryAnswer: "Mochi" }).success,
    ).toBe(false);
    expect(syncPairingRequestSchema.safeParse({ code: "ABCD2345", clientName: "" }).success).toBe(
      false,
    );
  });

  it("parses the granted credential response", () => {
    const result = {
      clientId: "client-1",
      clientName: "工作资料",
      token: "token-1",
      pairedAt: 1_000,
    };
    expect(syncPairingResultSchema.parse(result)).toEqual(result);
    expect(syncPairingResultSchema.safeParse({ ...result, token: "" }).success).toBe(false);
  });

  it.each([
    { code: "pairing-code-invalid" },
    { code: "pairing-code-expired" },
    { code: "pairing-code-used" },
    { code: "pairing-request-invalid" },
    { code: "pairing-unavailable" },
  ])("round-trips a $code pairing error", (error) => {
    expect(parsePairingError(error)).toEqual(error);
  });
});
