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
];

async function createReleaseDir(names) {
  const releaseDir = await mkdtemp(path.join(os.tmpdir(), "stay-key-release-"));
  await mkdir(path.join(releaseDir, "desktop"), { recursive: true });
  for (const name of names) {
    await writeFile(path.join(releaseDir, name), name);
  }
  return releaseDir;
}

test("accepts a complete macOS-only dual-client release with one product version", async () => {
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

test("rejects Windows artifacts in the default formal release", async () => {
  const releaseDir = await createReleaseDir([
    ...ARTIFACTS,
    `stay-key-desktop-windows-x64-${VERSION}.exe`,
  ]);
  try {
    await assert.rejects(
      checkReleaseArtifacts({ releaseDir, version: VERSION }),
      /Unexpected release artifacts/,
    );
  } finally {
    await rm(releaseDir, { recursive: true, force: true });
  }
});

const WINDOWS_CANDIDATE_ARTIFACTS = [
  `stay-key-${VERSION}.zip`,
  `stay-key-desktop-windows-x64-${VERSION}.exe`,
  `stay-key-desktop-windows-x64-${VERSION}.nupkg`,
  `stay-key-desktop-windows-x64-${VERSION}-RELEASES`,
];

test("accepts a Windows-only signed candidate artifact set", async () => {
  const releaseDir = await createReleaseDir(WINDOWS_CANDIDATE_ARTIFACTS);
  try {
    assert.deepEqual(
      await checkReleaseArtifacts({ releaseDir, version: VERSION, platforms: ["win32"] }),
      WINDOWS_CANDIDATE_ARTIFACTS,
    );
  } finally {
    await rm(releaseDir, { recursive: true, force: true });
  }
});

test("rejects a Windows candidate with a missing Squirrel artifact", async () => {
  for (const missing of WINDOWS_CANDIDATE_ARTIFACTS.slice(1)) {
    const releaseDir = await createReleaseDir(
      WINDOWS_CANDIDATE_ARTIFACTS.filter((name) => name !== missing),
    );
    try {
      await assert.rejects(
        checkReleaseArtifacts({ releaseDir, version: VERSION, platforms: ["win32"] }),
        new RegExp(missing.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
      );
    } finally {
      await rm(releaseDir, { recursive: true, force: true });
    }
  }
});

test("rejects macOS artifacts in a Windows-only candidate", async () => {
  const releaseDir = await createReleaseDir([
    ...WINDOWS_CANDIDATE_ARTIFACTS,
    `stay-key-desktop-macos-${VERSION}.dmg`,
  ]);
  try {
    await assert.rejects(
      checkReleaseArtifacts({ releaseDir, version: VERSION, platforms: ["win32"] }),
      /Unexpected release artifacts/,
    );
  } finally {
    await rm(releaseDir, { recursive: true, force: true });
  }
});

test("rejects stale Windows candidate artifacts", async () => {
  const releaseDir = await createReleaseDir([
    ...WINDOWS_CANDIDATE_ARTIFACTS,
    "stay-key-desktop-windows-x64-1.2.2.exe",
  ]);
  try {
    await assert.rejects(
      checkReleaseArtifacts({ releaseDir, version: VERSION, platforms: ["win32"] }),
      /1\.2\.2/,
    );
  } finally {
    await rm(releaseDir, { recursive: true, force: true });
  }
});

test("rejects unsupported candidate artifact platforms", async () => {
  const releaseDir = await createReleaseDir(WINDOWS_CANDIDATE_ARTIFACTS);
  try {
    await assert.rejects(
      checkReleaseArtifacts({ releaseDir, version: VERSION, platforms: ["linux"] }),
      /Unsupported release artifact platforms/,
    );
  } finally {
    await rm(releaseDir, { recursive: true, force: true });
  }
});

const MACOS_CANDIDATE_ARTIFACTS = [
  `stay-key-${VERSION}.zip`,
  `stay-key-desktop-macos-${VERSION}.dmg`,
  `stay-key-desktop-macos-${VERSION}.zip`,
];

test("accepts a macOS-only signed candidate artifact set", async () => {
  const releaseDir = await createReleaseDir(MACOS_CANDIDATE_ARTIFACTS);
  try {
    assert.deepEqual(
      await checkReleaseArtifacts({ releaseDir, version: VERSION, platforms: ["darwin"] }),
      MACOS_CANDIDATE_ARTIFACTS,
    );
  } finally {
    await rm(releaseDir, { recursive: true, force: true });
  }
});

test("rejects a macOS candidate missing the DMG or ZIP", async () => {
  for (const missing of MACOS_CANDIDATE_ARTIFACTS.slice(1)) {
    const releaseDir = await createReleaseDir(
      MACOS_CANDIDATE_ARTIFACTS.filter((name) => name !== missing),
    );
    try {
      await assert.rejects(
        checkReleaseArtifacts({ releaseDir, version: VERSION, platforms: ["darwin"] }),
        new RegExp(missing.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
      );
    } finally {
      await rm(releaseDir, { recursive: true, force: true });
    }
  }
});

test("rejects Windows artifacts in a macOS-only candidate", async () => {
  const releaseDir = await createReleaseDir([
    ...MACOS_CANDIDATE_ARTIFACTS,
    `stay-key-desktop-windows-x64-${VERSION}.exe`,
  ]);
  try {
    await assert.rejects(
      checkReleaseArtifacts({ releaseDir, version: VERSION, platforms: ["darwin"] }),
      /Unexpected release artifacts/,
    );
  } finally {
    await rm(releaseDir, { recursive: true, force: true });
  }
});
