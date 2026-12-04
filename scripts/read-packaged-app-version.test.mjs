import assert from "node:assert/strict";
import { access, copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createPackage } from "@electron/asar";

import { readPackagedAppVersion } from "./read-packaged-app-version.mjs";

test("reads the packaged version without extracting files into the workspace", async () => {
  const rootDir = await mkdtemp(path.join(os.tmpdir(), "stay-key-asar-"));
  try {
    const sourceDir = path.join(rootDir, "source");
    const archivePath = path.join(rootDir, "app.asar");
    await mkdir(sourceDir);
    await writeFile(
      path.join(sourceDir, "package.json"),
      JSON.stringify({ name: "@stay-key/desktop", version: "9.8.7" }),
    );
    await createPackage(sourceDir, archivePath);

    assert.equal(await readPackagedAppVersion(archivePath), "9.8.7");
    await assert.rejects(access(path.join(rootDir, "package.json")));

    const appDir = path.join(rootDir, "Stay Key.app");
    const resourcesDir = path.join(appDir, "Contents/Resources");
    await mkdir(resourcesDir, { recursive: true });
    await copyFile(archivePath, path.join(resourcesDir, "app.asar"));
    assert.equal(await readPackagedAppVersion(appDir), "9.8.7");
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});
