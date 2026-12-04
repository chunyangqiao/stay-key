import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { chromeExtensionVersion } from "./chrome-extension-version.mjs";
import { listWorkspacePackages } from "./list-workspace-packages.mjs";

async function readPackage(packageDir) {
  const packageJsonPath = path.join(packageDir, "package.json");
  const packageJson = JSON.parse(await readFile(packageJsonPath, "utf8"));
  return { packageDir, packageJson };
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
