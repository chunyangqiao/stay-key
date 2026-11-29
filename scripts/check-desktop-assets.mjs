import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const rendererDir = path.join(rootDir, "apps/desktop/.vite/renderer/main_window");
const mainBundle = path.join(rootDir, "apps/desktop/.vite/build/main.cjs");
const sourceDir = path.join(rootDir, "packages/assets/icons");

const iconNames = await readdir(sourceDir);

for (const name of iconNames) {
  const built = await readFile(path.join(rendererDir, name));
  const source = await readFile(path.join(sourceDir, name));
  if (!built.equals(source)) {
    console.error(`Built icon ${name} differs from packages/assets/icons/${name}.`);
    process.exit(1);
  }
}

const main = await readFile(mainBundle, "utf8");
if (!main.includes("data:image/png;base64,")) {
  console.error("The main bundle has no inlined tray icon; a packaged app would ship without it.");
  process.exit(1);
}

console.log(`Verified ${iconNames.length} desktop renderer icons and the inlined tray icon.`);