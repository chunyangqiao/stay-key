import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { collectDesktopArtifacts } from "./collect-desktop-artifacts.mjs";

async function createForgeOutput(rootDir, files) {
  for (const relativePath of files) {
    const filePath = path.join(rootDir, "apps/desktop/out/make", relativePath);
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, relativePath);
  }
}

test("collects macOS DMG and ZIP under deterministic release names", async () => {
  const rootDir = await mkdtemp(path.join(os.tmpdir(), "stay-key-collect-"));
  try {
    await createForgeOutput(rootDir, [
      "dmg/universal/Stay Key-1.2.3-universal.dmg",
      "zip/darwin/universal/Stay Key-1.2.3.zip",
    ]);
    const artifacts = await collectDesktopArtifacts({
      rootDir,
      platform: "darwin",
      version: "1.2.3",
      releaseBuild: true,
    });
    assert.deepEqual(
      artifacts.map((artifact) => path.basename(artifact)),
      ["stay-key-desktop-macos-1.2.3.dmg", "stay-key-desktop-macos-1.2.3.zip"],
    );
    assert.equal(
      await readFile(artifacts[0], "utf8"),
      "dmg/universal/Stay Key-1.2.3-universal.dmg",
    );
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});

test("collects the Windows Squirrel installer, package, and RELEASES file", async () => {
  const rootDir = await mkdtemp(path.join(os.tmpdir(), "stay-key-collect-"));
  try {
    await createForgeOutput(rootDir, [
      "squirrel.windows/x64/Stay Key-1.2.3 Setup.exe",
      "squirrel.windows/x64/stay-key-1.2.3-full.nupkg",
      "squirrel.windows/x64/RELEASES",
    ]);
    const artifacts = await collectDesktopArtifacts({
      rootDir,
      platform: "win32",
      version: "1.2.3",
      releaseBuild: true,
    });
    assert.deepEqual(
      artifacts.map((artifact) => path.basename(artifact)),
      [
        "stay-key-desktop-windows-x64-1.2.3.exe",
        "stay-key-desktop-windows-x64-1.2.3.nupkg",
        "stay-key-desktop-windows-x64-1.2.3-RELEASES",
      ],
    );
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});

test("fails instead of publishing a partial Desktop artifact set", async () => {
  const rootDir = await mkdtemp(path.join(os.tmpdir(), "stay-key-collect-"));
  try {
    await createForgeOutput(rootDir, ["dmg/arm64/Stay Key-1.2.3-arm64.dmg"]);
    await assert.rejects(
      collectDesktopArtifacts({
        rootDir,
        platform: "darwin",
        version: "1.2.3",
        releaseBuild: true,
      }),
      /ZIP/i,
    );
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});

test("rejects Desktop artifacts from another product version", async () => {
  const rootDir = await mkdtemp(path.join(os.tmpdir(), "stay-key-collect-"));
  try {
    await createForgeOutput(rootDir, [
      "dmg/arm64/Stay Key-1.2.2-arm64.dmg",
      "zip/darwin/arm64/Stay Key-1.2.2.zip",
    ]);
    await assert.rejects(
      collectDesktopArtifacts({
        rootDir,
        platform: "darwin",
        version: "1.2.3",
        releaseBuild: true,
      }),
      /macOS DMG/,
    );
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});

test("refuses to collect artifacts without an explicit release build", async () => {
  const rootDir = await mkdtemp(path.join(os.tmpdir(), "stay-key-collect-"));
  try {
    await createForgeOutput(rootDir, [
      "dmg/universal/Stay Key-1.2.3-universal.dmg",
      "zip/darwin/universal/Stay Key-1.2.3.zip",
    ]);
    await assert.rejects(
      collectDesktopArtifacts({ rootDir, platform: "darwin", version: "1.2.3" }),
      /unsigned local Desktop artifacts/,
    );
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});

test("rejects explicitly unsigned local artifacts during release collection", async () => {
  const rootDir = await mkdtemp(path.join(os.tmpdir(), "stay-key-collect-"));
  try {
    await createForgeOutput(rootDir, [
      "dmg/universal/Stay Key (Unsigned)-1.2.3-universal.dmg",
      "zip/darwin/universal/Stay Key (Unsigned)-1.2.3.zip",
    ]);
    await assert.rejects(
      collectDesktopArtifacts({
        rootDir,
        platform: "darwin",
        version: "1.2.3",
        releaseBuild: true,
      }),
      /unsigned local Desktop artifacts/i,
    );
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});

test("rejects unsigned Windows Squirrel package names during release collection", async () => {
  const rootDir = await mkdtemp(path.join(os.tmpdir(), "stay-key-collect-"));
  try {
    await createForgeOutput(rootDir, [
      "squirrel.windows/x64/Stay Key-1.2.3 Setup.exe",
      "squirrel.windows/x64/stay-key-unsigned-1.2.3-full.nupkg",
      "squirrel.windows/x64/RELEASES",
    ]);
    await assert.rejects(
      collectDesktopArtifacts({
        rootDir,
        platform: "win32",
        version: "1.2.3",
        releaseBuild: true,
      }),
      /unsigned local Desktop artifacts/i,
    );
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});
