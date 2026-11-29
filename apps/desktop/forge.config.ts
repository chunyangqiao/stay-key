import { VitePlugin } from "@electron-forge/plugin-vite";

import type { ForgeConfig } from "@electron-forge/shared-types";

const config: ForgeConfig = {
  packagerConfig: {
    name: "Stay Key",
    executableName: "stay-key",
    asar: true,
    appBundleId: "com.staykey.desktop",
    appCategoryType: "public.app-category.productivity",
  },
  rebuildConfig: {},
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