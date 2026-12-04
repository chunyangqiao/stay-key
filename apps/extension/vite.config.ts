import path from "node:path";
import { fileURLToPath } from "node:url";

import { crx } from "@crxjs/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import zip from "vite-plugin-zip-pack";

import manifest from "./manifest.config.ts";
import rootPkg from "../../package.json" with { type: "json" };

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const sharedIconsDir = path.dirname(
  fileURLToPath(import.meta.resolve("@stay-key/assets/icons/icon16.png")),
);

export default defineConfig({
  publicDir: sharedIconsDir,
  plugins: [
    react(),
    tailwindcss(),
    crx({ manifest }),
    zip({
      outDir: path.resolve(rootDir, "../../release"),
      outFileName: `stay-key-${rootPkg.version}.zip`,
    }),
  ],
  resolve: {
    alias: {
      "@": path.resolve(rootDir, "./src"),
    },
  },
  server: {
    cors: {
      origin: [/chrome-extension:\/\//],
    },
  },
});
