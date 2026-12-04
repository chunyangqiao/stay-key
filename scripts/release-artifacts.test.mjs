import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { checkReleaseArtifacts } from "./check-release-artifacts.mjs";

const VERSION = "1.2.3";
const ARTIFACTS = [
  `stay-key-${VERSION}.zip`,
  `stay-key-desktop-macos-${VERSION}.dmg`,
  `stay-key-desktop-macos-${VERSION}.zip`,
  `stay-key-desktop-windows-x64-${VERSION}.exe`,
  `stay-key-desktop-windows-x64-${VERSION}.nupkg`,
  `stay-key-desktop-windows-x64-${VERSION}-RELEASES`,
];

async function createReleaseDir(names) {
  const releaseDir = await mkdtemp(path.join(os.tmpdir(), "stay-key-release-"));
  await mkdir(path.join(releaseDir, "desktop"), { recursive: true });
  for (const name of names) {
    await writeFile(path.join(releaseDir, name), name);
  }
  return releaseDir;
}

test("accepts a complete dual-client release with one product version", async () => {
  const releaseDir = await createReleaseDir(ARTIFACTS);
  try {
    assert.deepEqual(await checkReleaseArtifacts({ releaseDir, version: VERSION }), ARTIFACTS);
  } finally {
    await rm(releaseDir, { recursive: true, force: true });
  }
});

test("rejects a release that is missing either client or a Desktop artifact", async () => {
  const releaseDir = await createReleaseDir(ARTIFACTS.filter((name) => !name.endsWith(".dmg")));
  try {
    await assert.rejects(checkReleaseArtifacts({ releaseDir, version: VERSION }), /dmg/);
  } finally {
    await rm(releaseDir, { recursive: true, force: true });
  }
});

test("rejects stale or mixed-version release artifacts", async () => {
  const releaseDir = await createReleaseDir([...ARTIFACTS, "stay-key-1.2.2.zip"]);
  try {
    await assert.rejects(checkReleaseArtifacts({ releaseDir, version: VERSION }), /1\.2\.2/);
  } finally {
    await rm(releaseDir, { recursive: true, force: true });
  }
});
