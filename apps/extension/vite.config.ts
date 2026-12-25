import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { crx } from "@crxjs/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import zip from "vite-plugin-zip-pack";

import rootPkg from "../../package.json" with { type: "json" };
import manifest from "./manifest.config.ts";

import type { CrxPlugin } from "@crxjs/vite-plugin";

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const CLIPBOARD_PAGE = "src/offscreen/clipboard.html";
const fontLicense = await readFile(
  fileURLToPath(import.meta.resolve("@stay-key/assets/fonts/LICENSE")),
  "utf8",
);
const sharedIconsDir = path.dirname(
  fileURLToPath(import.meta.resolve("@stay-key/assets/icons/icon16.png")),
);

const devClipboardPage: CrxPlugin = {
  name: "crx:dev-clipboard-page",
  apply: "serve",
  // The offscreen document must load directly, not through CRXJS's dev HTML loader.
  configureServer(server) {
    server.middlewares.use(`/${CLIPBOARD_PAGE}`, (_request, response, next) => {
      void (async () => {
        const html = await readFile(path.join(rootDir, CLIPBOARD_PAGE), "utf8");
        response.setHeader("Content-Type", "text/html; charset=utf-8");
        response.end(html);
      })().catch(next);
    });
  },
  async renderCrxManifest() {
    this.emitFile({
      type: "asset",
      fileName: CLIPBOARD_PAGE,
      source: await readFile(path.join(rootDir, CLIPBOARD_PAGE), "utf8"),
    });
  },
};

export default defineConfig({
  publicDir: sharedIconsDir,
  build: {
    rollupOptions: { input: { clipboard: path.join(rootDir, CLIPBOARD_PAGE) } },
  },
  plugins: [
    react(),
    tailwindcss(),
    crx({ manifest }),
    devClipboardPage,
    {
      name: "stay-key-font-license",
      generateBundle() {
        this.emitFile({ type: "asset", fileName: "FONT-LICENSE.txt", source: fontLicense });
      },
    },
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
