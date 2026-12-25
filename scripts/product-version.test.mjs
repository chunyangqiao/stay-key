import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { checkProductVersion } from "./check-product-version.mjs";
import { chromeExtensionVersion } from "./chrome-extension-version.mjs";

async function writePackage(rootDir, relativePath, name, version) {
  const packageDir = path.join(rootDir, relativePath);
  await mkdir(packageDir, { recursive: true });
  await writeFile(path.join(packageDir, "package.json"), JSON.stringify({ name, version }));
}

async function createWorkspace(versions) {
  const rootDir = await mkdtemp(path.join(os.tmpdir(), "stay-key-version-"));
  await writePackage(rootDir, ".", "stay-key", versions.root);
  await writePackage(rootDir, "apps/desktop", "@stay-key/desktop", versions.desktop);
  await writePackage(rootDir, "apps/extension", "@stay-key/extension", versions.extension);
  await writePackage(rootDir, "packages/core", "@stay-key/core", versions.core);
  await writeFile(
    path.join(rootDir, "pnpm-workspace.yaml"),
    "packages:\n  - .\n  - apps/*\n  - packages/*\n",
  );
  return rootDir;
}

test("accepts one product version across the root, apps, and shared packages", async () => {
  const rootDir = await createWorkspace({
    root: "1.2.3",
    desktop: "1.2.3",
    extension: "1.2.3",
    core: "1.2.3",
  });

  try {
    await checkProductVersion(rootDir);
    const rootPackage = JSON.parse(await readFile(path.join(rootDir, "package.json"), "utf8"));
    assert.equal(rootPackage.version, "1.2.3");
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});

test("rejects an application version that drifted from the root product version", async () => {
  const rootDir = await createWorkspace({
    root: "1.2.3",
    desktop: "1.2.4",
    extension: "1.2.3",
    core: "1.2.3",
  });

  try {
    await assert.rejects(checkProductVersion(rootDir), /@stay-key\/desktop/);
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});

test("derives Chrome-safe versions without losing the display version", () => {
  assert.equal(chromeExtensionVersion("1.2.3"), "1.2.3");
  assert.equal(chromeExtensionVersion("1.2.3-beta.4"), "1.2.3.5");
  assert.throws(() => chromeExtensionVersion("1.2.3-beta"), /Unsupported extension version/);
  assert.throws(() => chromeExtensionVersion("65536.0.0"), /Unsupported extension version/);
});
