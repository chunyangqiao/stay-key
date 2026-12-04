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

it("uses the root product version and allows unsigned local builds", async () => {
  vi.stubEnv("STAY_KEY_RELEASE", "");
  vi.resetModules();
  const rootPackage = JSON.parse(await readFile(path.join(rootDir, "package.json"), "utf8"));
  const { default: config } = (await import("../forge.config")) as { default: ForgeConfig };

  expect(config.packagerConfig?.appVersion).toBe(rootPackage.version);
  expect(config.packagerConfig?.osxSign).toBeUndefined();
  expect(config.packagerConfig?.osxNotarize).toBeUndefined();
  expect(config.packagerConfig?.windowsSign).toBeUndefined();
  expect(config.makers?.map((maker) => ("name" in maker ? maker.name : ""))).toEqual([
    "@electron-forge/maker-dmg",
    "@electron-forge/maker-zip",
    "@electron-forge/maker-squirrel",
  ]);
});

it("refuses a formal release without platform signing credentials", async () => {
  vi.stubEnv("STAY_KEY_RELEASE", "true");
  vi.stubEnv("MACOS_SIGNING_IDENTITY", "");
  vi.stubEnv("MACOS_NOTARY_PROFILE", "");
  vi.stubEnv("WINDOWS_CERTIFICATE_FILE", "");
  vi.stubEnv("WINDOWS_CERTIFICATE_PASSWORD", "");
  vi.resetModules();

  const expected =
    process.platform === "darwin"
      ? /MACOS_SIGNING_IDENTITY/
      : process.platform === "win32"
        ? /WINDOWS_CERTIFICATE_FILE/
        : /Signed Desktop releases are not supported/;
  await expect(import("../forge.config")).rejects.toThrow(expected);
});
