import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { chromeExtensionVersion } from "./chrome-extension-version.mjs";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distDir = path.join(rootDir, "apps/extension/dist");
const requireFromExtension = createRequire(path.join(rootDir, "apps/extension/package.json"));
const sourceDir = path.dirname(requireFromExtension.resolve("@stay-key/assets/icons/icon16.png"));
const sourceLicensePath = requireFromExtension.resolve("@stay-key/assets/fonts/LICENSE");

const manifest = JSON.parse(await readFile(path.join(distDir, "manifest.json"), "utf8"));
const productPackage = JSON.parse(await readFile(path.join(rootDir, "package.json"), "utf8"));
if (
  manifest.version !== chromeExtensionVersion(productPackage.version) ||
  manifest.version_name !== productPackage.version
) {
  console.error(
    `Built manifest version ${manifest.version}/${manifest.version_name} does not match product version ${productPackage.version}.`,
  );
  process.exit(1);
}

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
    console.error(
      `Built icon ${iconPath} differs from packages/assets/icons/${path.basename(iconPath)}.`,
    );
    process.exit(1);
  }
}

const builtLicense = await readFile(path.join(distDir, "FONT-LICENSE.txt"), "utf8");
const sourceLicense = await readFile(sourceLicensePath, "utf8");
if (builtLicense !== sourceLicense) {
  console.error("Built FONT-LICENSE.txt differs from packages/assets/fonts/LICENSE.");
  process.exit(1);
}

console.log(
  `Verified ${iconPaths.size} manifest icons and the font license against shared assets.`,
);
