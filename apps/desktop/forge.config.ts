import { VitePlugin } from "@electron-forge/plugin-vite";

import rootPkg from "../../package.json" with { type: "json" };

import type { ForgeConfig } from "@electron-forge/shared-types";

const releaseBuild = process.env.STAY_KEY_RELEASE === "true";

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required release signing environment variable: ${name}`);
  }
  return value;
}

function releaseSigningConfig(): NonNullable<ForgeConfig["packagerConfig"]> {
  if (!releaseBuild) {
    return {};
  }
  if (process.platform === "darwin") {
    return {
      osxSign: {
        identity: requiredEnv("MACOS_SIGNING_IDENTITY"),
        keychain: process.env.MACOS_KEYCHAIN,
        continueOnError: false,
      },
      osxNotarize: {
        keychainProfile: requiredEnv("MACOS_NOTARY_PROFILE"),
        keychain: process.env.MACOS_KEYCHAIN,
      },
    };
  }
  if (process.platform === "win32") {
    const certificateFile = requiredEnv("WINDOWS_CERTIFICATE_FILE");
    const certificatePassword = requiredEnv("WINDOWS_CERTIFICATE_PASSWORD");
    return {
      windowsSign: {
        certificateFile,
        certificatePassword,
        continueOnError: false,
      },
    };
  }
  throw new Error(`Signed Desktop releases are not supported on ${process.platform}.`);
}

const windowsCertificate =
  releaseBuild && process.platform === "win32"
    ? {
        certificateFile: requiredEnv("WINDOWS_CERTIFICATE_FILE"),
        certificatePassword: requiredEnv("WINDOWS_CERTIFICATE_PASSWORD"),
      }
    : undefined;

const config: ForgeConfig = {
  packagerConfig: {
    name: releaseBuild ? "Stay Key" : "Stay Key (Unsigned)",
    executableName: "stay-key",
    appVersion: rootPkg.version,
    asar: true,
    appBundleId: "com.staykey.desktop",
    appCategoryType: "public.app-category.productivity",
    ...releaseSigningConfig(),
  },
  rebuildConfig: {},
  makers: [
    {
      name: "@electron-forge/maker-dmg",
      platforms: ["darwin"],
      config: { format: "ULFO" },
    },
    {
      name: "@electron-forge/maker-zip",
      platforms: ["darwin"],
      config: {},
    },
    {
      name: "@electron-forge/maker-squirrel",
      platforms: ["win32"],
      config: {
        name: releaseBuild ? "stay-key" : "stay-key-unsigned",
        noMsi: true,
        noDelta: true,
        ...windowsCertificate,
        signWithParams: windowsCertificate
          ? "/a /fd sha256 /tr http://timestamp.digicert.com /td sha256"
          : undefined,
      },
    },
  ],
  plugins: [
    new VitePlugin({
      build: [
        {
          entry: "src/main/index.ts",
          config: "vite.main.config.ts",
          target: "main",
        },
        {
          entry: "src/preload/index.ts",
          config: "vite.preload.config.ts",
          target: "preload",
        },
      ],
      renderer: [
        {
          name: "main_window",
          config: "vite.renderer.config.ts",
        },
      ],
    }),
  ],
};

export default config;