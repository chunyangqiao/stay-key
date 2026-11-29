import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distDir = path.join(rootDir, "apps/extension/dist");
const sourceDir = path.join(rootDir, "packages/assets/icons");

const manifest = JSON.parse(await readFile(path.join(distDir, "manifest.json"), "utf8"));
const iconPaths = new Set([
  ...Object.values(manifest.icons ?? {}),
  ...Object.values(manifest.action?.default_icon ?? {}),
]);

if (iconPaths.size === 0) {
  console.error("manifest.json declares no icons; nothing to verify.");
  process.exit(1);
}

for (const iconPath of iconPaths) {
  const built = await readFile(path.join(distDir, iconPath));
  const source = await readFile(path.join(sourceDir, path.basename(iconPath)));
  if (!built.equals(source)) {
    console.error(`Built icon ${iconPath} differs from packages/assets/icons/${path.basename(iconPath)}.`);
    process.exit(1);
  }
}

console.log(`Verified ${iconPaths.size} manifest icons against shared assets.`);