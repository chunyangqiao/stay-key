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
const clipboardPage = "src/offscreen/clipboard.html";
const sharedIconsDir = path.dirname(
  fileURLToPath(import.meta.resolve("@stay-key/assets/icons/icon16.png")),
);

const devClipboardPage: CrxPlugin = {
  name: "crx:dev-clipboard-page",
  apply: "serve",
  // The offscreen document must load directly, not through CRXJS's dev HTML loader.
  configureServer(server) {
    server.middlewares.use(`/${clipboardPage}`, (_request, response, next) => {
      void (async () => {
        const html = await readFile(path.join(rootDir, clipboardPage), "utf8");
        response.setHeader("Content-Type", "text/html; charset=utf-8");
        response.end(html);
      })().catch(next);
    });
  },
  async renderCrxManifest() {
    this.emitFile({
      type: "asset",
      fileName: clipboardPage,
      source: await readFile(path.join(rootDir, clipboardPage), "utf8"),
    });
  },
};

export default defineConfig({
  publicDir: sharedIconsDir,
  build: {
    rollupOptions: { input: { clipboard: path.join(rootDir, clipboardPage) } },
  },
  plugins: [
    react(),
    tailwindcss(),
    crx({ manifest }),
    devClipboardPage,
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
