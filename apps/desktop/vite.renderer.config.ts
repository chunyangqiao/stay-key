import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const sharedIconsDir = path.dirname(
  fileURLToPath(import.meta.resolve("@stay-key/assets/icons/icon16.png")),
);
const fontLicense = await readFile(
  fileURLToPath(import.meta.resolve("@stay-key/assets/fonts/LICENSE")),
  "utf8",
);

export default defineConfig({
  publicDir: sharedIconsDir,
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "stay-key-font-license",
      generateBundle() {
        this.emitFile({ type: "asset", fileName: "FONT-LICENSE.txt", source: fontLicense });
      },
    },
  ],
  resolve: {
    // Forge defaults this to true, which hides pnpm's per-package dependencies from the resolver.
    preserveSymlinks: false,
    alias: {
      "@": path.resolve(rootDir, "./src"),
    },
  },
});