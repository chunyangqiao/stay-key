import { access, stat } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { extractFile } from "@electron/asar";

async function resolveArchivePath(inputPath) {
  const absolutePath = path.resolve(inputPath);
  const info = await stat(absolutePath);
  if (info.isFile() && absolutePath.endsWith(".asar")) {
    return absolutePath;
  }
  if (info.isDirectory()) {
    for (const candidate of [
      path.join(absolutePath, "Contents/Resources/app.asar"),
      path.join(absolutePath, "resources/app.asar"),
    ]) {
      try {
        await access(candidate);
        return candidate;
      } catch {
        continue;
      }
    }
  }
  throw new Error(`Expected an .asar archive or packaged Electron app directory: ${inputPath}`);
}

export async function readPackagedAppVersion(inputPath) {
  const archivePath = await resolveArchivePath(inputPath);
  const packageJson = JSON.parse(extractFile(archivePath, "package.json").toString("utf8"));
  if (typeof packageJson.version !== "string" || packageJson.version.length === 0) {
    throw new Error(`Packaged app has no valid version in ${archivePath}.`);
  }
  return packageJson.version;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const inputPath = process.argv[2];
  if (!inputPath) {
    throw new Error("Usage: node scripts/read-packaged-app-version.mjs <app.asar|packaged-app>");
  }
  console.log(await readPackagedAppVersion(inputPath));
}
