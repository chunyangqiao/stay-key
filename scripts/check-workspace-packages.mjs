import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pnpmCommand = process.platform === "win32" ? "pnpm.cmd" : "pnpm";

const config = JSON.parse(await readFile(path.join(rootDir, ".changeset/config.json"), "utf8"));
const fixedGroup = new Set(config.fixed.flat());

const output = execFileSync(pnpmCommand, ["list", "-r", "--depth", "-1", "--json"], {
  cwd: rootDir,
  encoding: "utf8",
  stdio: ["ignore", "pipe", "inherit"],
  shell: process.platform === "win32",
});
const packages = JSON.parse(output);
const packageNames = new Set(packages.map((pkg) => pkg.name));
const publicPackages = packages.filter((pkg) => pkg.private !== true);

if (publicPackages.length > 0) {
  console.error("Workspace packages must stay private:");
  for (const pkg of publicPackages) {
    console.error(`  - ${pkg.name} (${path.relative(rootDir, pkg.path) || "."})`);
  }
  process.exit(1);
}

const missingFromFixedGroup = packages
  .filter((pkg) => !fixedGroup.has(pkg.name))
  .map((pkg) => `${pkg.name} (${path.relative(rootDir, pkg.path) || "."})`);
const unknownFixedGroupEntries = [...fixedGroup].filter((name) => !packageNames.has(name));

if (missingFromFixedGroup.length > 0 || unknownFixedGroupEntries.length > 0) {
  if (missingFromFixedGroup.length > 0) {
    console.error("Workspace packages missing from the Changesets fixed group:");
    for (const entry of missingFromFixedGroup) {
      console.error(`  - ${entry}`);
    }
  }

  if (unknownFixedGroupEntries.length > 0) {
    console.error("Changesets fixed group entries that are not workspace packages:");
    for (const name of unknownFixedGroupEntries) {
      console.error(`  - ${name}`);
    }
  }

  console.error("Update `fixed` in .changeset/config.json.");
  process.exit(1);
}

console.log(`Verified ${packages.length} workspace packages are in the Changesets fixed group.`);
