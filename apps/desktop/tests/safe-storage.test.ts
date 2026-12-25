import { beforeEach, expect, it, vi } from "vitest";

import { createSafeStorageProtector } from "@/main/safe-storage";

const safeStorage = vi.hoisted(() => ({
  isEncryptionAvailable: vi.fn(() => true),
  getSelectedStorageBackend: vi.fn(),
  encryptString: vi.fn((value: string) => Buffer.from(`encrypted:${value}`, "utf8")),
  decryptString: vi.fn((value: Buffer) => value.toString("utf8").slice("encrypted:".length)),
}));

vi.mock("electron", () => ({ safeStorage }));

beforeEach(() => {
  safeStorage.isEncryptionAvailable.mockReturnValue(true);
  safeStorage.getSelectedStorageBackend.mockReturnValue("gnome_libsecret");
});

it("uses the OS safeStorage encryption for credentials", () => {
  const protector = createSafeStorageProtector("darwin");

  expect(protector.isAvailable()).toBe(true);
  const encrypted = protector.encrypt("client-token");
  expect(safeStorage.encryptString).toHaveBeenCalledWith("client-token");
  expect(protector.decrypt(encrypted)).toBe("client-token");
});

it("uses the current platform when none is supplied", () => {
  expect(createSafeStorageProtector().isAvailable()).toBe(true);
});

it("blocks pairing when the OS key store is unavailable", () => {
  safeStorage.isEncryptionAvailable.mockReturnValue(false);

  expect(createSafeStorageProtector("darwin").isAvailable()).toBe(false);
});

it("rejects the Linux basic_text fallback that does not use an OS key store", () => {
  safeStorage.getSelectedStorageBackend.mockReturnValue("basic_text");

  expect(createSafeStorageProtector("linux").isAvailable()).toBe(false);
  expect(createSafeStorageProtector("darwin").isAvailable()).toBe(true);
});
