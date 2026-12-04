import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, expect, it, vi } from "vitest";

import type { ForgeConfig } from "@electron-forge/shared-types";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function importConfigForPlatform(platform: NodeJS.Platform) {
  const descriptor = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { value: platform });
  try {
    vi.resetModules();
    return (await import("../forge.config")) as { default: ForgeConfig };
  } finally {
    Object.defineProperty(process, "platform", descriptor!);
    vi.resetModules();
  }
}

function squirrelConfig(config: ForgeConfig) {
  const squirrel = config.makers?.find(
    (maker) => "name" in maker && maker.name === "@electron-forge/maker-squirrel",
  );
  if (!squirrel || !("config" in squirrel)) {
    throw new Error("Missing Squirrel maker config.");
  }
  return squirrel.config;
}

it("uses the root product version and marks local builds as unsigned", async () => {
  vi.stubEnv("STAY_KEY_RELEASE", "");
  const rootPackage = JSON.parse(await readFile(path.join(rootDir, "package.json"), "utf8"));
  const { default: config } = await importConfigForPlatform(process.platform);

  expect(config.packagerConfig?.appVersion).toBe(rootPackage.version);
  expect(config.packagerConfig?.name).toBe("Stay Key (Unsigned)");
  expect(config.packagerConfig?.osxSign).toBeUndefined();
  expect(config.packagerConfig?.osxNotarize).toBeUndefined();
  expect(config.packagerConfig?.windowsSign).toBeUndefined();
  expect(config.makers?.map((maker) => ("name" in maker ? maker.name : ""))).toEqual([
    "@electron-forge/maker-dmg",
    "@electron-forge/maker-zip",
    "@electron-forge/maker-squirrel",
  ]);
  expect(squirrelConfig(config)).toMatchObject({
    name: "stay-key-unsigned",
  });
});

it.each([
  ["darwin", /MACOS_SIGNING_IDENTITY/],
  ["win32", /WINDOWS_CERTIFICATE_FILE/],
] as const)("refuses a %s release without signing credentials", async (platform, expected) => {
  vi.stubEnv("STAY_KEY_RELEASE", "true");
  vi.stubEnv("MACOS_SIGNING_IDENTITY", "");
  vi.stubEnv("MACOS_NOTARY_PROFILE", "");
  vi.stubEnv("WINDOWS_CERTIFICATE_FILE", "");
  vi.stubEnv("WINDOWS_CERTIFICATE_PASSWORD", "");

  await expect(importConfigForPlatform(platform)).rejects.toThrow(expected);
});

it("configures fail-closed macOS signing and notarization", async () => {
  vi.stubEnv("STAY_KEY_RELEASE", "true");
  vi.stubEnv("MACOS_SIGNING_IDENTITY", "Developer ID Application: Stay Key");
  vi.stubEnv("MACOS_NOTARY_PROFILE", "stay-key-release");
  vi.stubEnv("MACOS_KEYCHAIN", "/tmp/stay-key-release.keychain-db");
  const { default: config } = await importConfigForPlatform("darwin");

  expect(config.packagerConfig?.name).toBe("Stay Key");
  expect(config.packagerConfig?.osxSign).toMatchObject({
    identity: "Developer ID Application: Stay Key",
    keychain: "/tmp/stay-key-release.keychain-db",
    continueOnError: false,
  });
  expect(config.packagerConfig?.osxNotarize).toEqual({
    keychainProfile: "stay-key-release",
    keychain: "/tmp/stay-key-release.keychain-db",
  });
});

it("configures fail-closed Windows application and Squirrel signing", async () => {
  vi.stubEnv("STAY_KEY_RELEASE", "true");
  vi.stubEnv("WINDOWS_CERTIFICATE_FILE", "C:/tmp/stay-key.pfx");
  vi.stubEnv("WINDOWS_CERTIFICATE_PASSWORD", "test-password");
  const { default: config } = await importConfigForPlatform("win32");
  expect(config.packagerConfig?.name).toBe("Stay Key");
  expect(config.packagerConfig?.windowsSign).toEqual({
    certificateFile: "C:/tmp/stay-key.pfx",
    certificatePassword: "test-password",
    continueOnError: false,
  });
  expect(squirrelConfig(config)).toMatchObject({
    certificateFile: "C:/tmp/stay-key.pfx",
    certificatePassword: "test-password",
    signWithParams: "/a /fd sha256 /tr http://timestamp.digicert.com /td sha256",
  });
});

it("refuses formal releases on unsupported hosts", async () => {
  vi.stubEnv("STAY_KEY_RELEASE", "true");

  await expect(importConfigForPlatform("linux")).rejects.toThrow(
    /Signed Desktop releases are not supported/,
  );
});
