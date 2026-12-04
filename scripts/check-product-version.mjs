import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { chromeExtensionVersion } from "./chrome-extension-version.mjs";

async function readPackage(packageDir) {
  const packageJsonPath = path.join(packageDir, "package.json");
  const packageJson = JSON.parse(await readFile(packageJsonPath, "utf8"));
  return { packageDir, packageJson };
}

function listWorkspacePackages(rootDir) {
  const pnpmCommand = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
  const output = execFileSync(pnpmCommand, ["list", "-r", "--depth", "-1", "--json"], {
    cwd: rootDir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    shell: process.platform === "win32",
  });
  return JSON.parse(output);
}

export async function checkProductVersion(rootDir) {
  const rootPackage = await readPackage(rootDir);
  const version = rootPackage.packageJson.version;
  chromeExtensionVersion(version);

  const mismatches = listWorkspacePackages(rootDir)
    .filter((packageJson) => packageJson.version !== version)
    .map((packageJson) => `${packageJson.name}: ${packageJson.version}`);

  if (mismatches.length > 0) {
    throw new Error(
      `Product version drift from stay-key@${version}:\n${mismatches.map((item) => `  - ${item}`).join("\n")}`,
    );
  }

  return version;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const version = await checkProductVersion(rootDir);
  console.log(`Verified product version ${version} across all workspace packages.`);
}
