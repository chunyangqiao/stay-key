import { readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const rendererDir = path.join(rootDir, "apps/desktop/.vite/renderer/main_window");
const buildDir = path.join(rootDir, "apps/desktop/.vite/build");
const requireFromDesktop = createRequire(path.join(rootDir, "apps/desktop/package.json"));
const sourceDir = path.dirname(requireFromDesktop.resolve("@stay-key/assets/icons/icon16.png"));
const sourceLicensePath = requireFromDesktop.resolve("@stay-key/assets/fonts/LICENSE");

const iconNames = await readdir(sourceDir);

for (const name of iconNames) {
  const built = await readFile(path.join(rendererDir, name));
  const source = await readFile(path.join(sourceDir, name));
  if (!built.equals(source)) {
    console.error(`Built icon ${name} differs from packages/assets/icons/${name}.`);
    process.exit(1);
  }
}

const builtLicense = await readFile(path.join(rendererDir, "FONT-LICENSE.txt"), "utf8");
const sourceLicense = await readFile(sourceLicensePath, "utf8");
if (builtLicense !== sourceLicense) {
  console.error("Built FONT-LICENSE.txt differs from packages/assets/fonts/LICENSE.");
  process.exit(1);
}

// Forge derives these define keys from the renderer name in forge.config.ts. A name
// mismatch leaves the identifier unreplaced, which fails at launch rather than at build.
const unreplacedDefine = /\b[A-Z0-9_]+_VITE_(?:NAME|DEV_SERVER_URL)\b/;

for (const name of ["main.cjs", "preload.cjs"]) {
  const bundle = await readFile(path.join(buildDir, name), "utf8").catch(() => {
    console.error(
      `Missing apps/desktop/.vite/build/${name}; main and preload must emit distinct bundle names.`,
    );
    process.exit(1);
  });

  const unreplaced = unreplacedDefine.exec(bundle);
  if (unreplaced) {
    console.error(
      `${name} still references ${unreplaced[0]}; the renderer name in forge.config.ts does not match.`,
    );
    process.exit(1);
  }

  if (name === "main.cjs" && !bundle.includes("data:image/png;base64,")) {
    console.error(
      "The main bundle has no inlined tray icon; a packaged app would ship without it.",
    );
    process.exit(1);
  }
}

console.log(
  `Verified ${iconNames.length} desktop renderer icons, the font license, both process bundles, and the inlined tray icon.`,
);
