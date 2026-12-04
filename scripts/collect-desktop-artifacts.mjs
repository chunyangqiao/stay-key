import { copyFile, mkdir, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

async function listFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const files = [];
  for (const entry of entries) {
    const entryPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listFiles(entryPath)));
    } else if (entry.isFile()) {
      files.push(entryPath);
    }
  }
  return files;
}

function selectArtifact(files, pattern, label) {
  const matches = files.filter((file) => pattern.test(file));
  if (matches.length !== 1) {
    throw new Error(`Expected one ${label} in Desktop make output, found ${matches.length}.`);
  }
  return matches[0];
}

function versionPattern(version, suffixPattern) {
  const escapedVersion = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`${escapedVersion}${suffixPattern}`, "i");
}

export async function collectDesktopArtifacts({
  rootDir,
  platform,
  version,
  releaseBuild = false,
}) {
  if (!releaseBuild) {
    throw new Error("Refusing to collect unsigned local Desktop artifacts for a release.");
  }

  const makeDir = path.join(rootDir, "apps/desktop/out/make");
  const releaseDir = path.join(rootDir, "release");
  await mkdir(releaseDir, { recursive: true });
  const files = await listFiles(makeDir);
  const unsigned = files.filter((file) => /\(unsigned\)|-unsigned/i.test(path.basename(file)));
  if (unsigned.length > 0) {
    throw new Error(
      `Refusing unsigned local Desktop artifacts:\n${unsigned
        .map((file) => `  - ${path.relative(rootDir, file)}`)
        .join("\n")}`,
    );
  }

  let selected;
  if (platform === "darwin") {
    selected = [
      {
        source: selectArtifact(files, versionPattern(version, ".*\\.dmg$"), "macOS DMG"),
        name: `stay-key-desktop-macos-${version}.dmg`,
      },
      {
        source: selectArtifact(files, versionPattern(version, ".*\\.zip$"), "macOS ZIP"),
        name: `stay-key-desktop-macos-${version}.zip`,
      },
    ];
  } else if (platform === "win32") {
    selected = [
      {
        source: selectArtifact(
          files,
          versionPattern(version, " Setup\\.exe$"),
          "Windows Squirrel installer",
        ),
        name: `stay-key-desktop-windows-x64-${version}.exe`,
      },
      {
        source: selectArtifact(
          files,
          versionPattern(version, "-full\\.nupkg$"),
          "Windows Squirrel package",
        ),
        name: `stay-key-desktop-windows-x64-${version}.nupkg`,
      },
      {
        source: selectArtifact(files, /[/\\]RELEASES$/i, "Windows RELEASES file"),
        name: `stay-key-desktop-windows-x64-${version}-RELEASES`,
      },
    ];
  } else {
    throw new Error(`Unsupported Desktop release platform: ${platform}`);
  }

  const artifacts = [];
  for (const { source, name } of selected) {
    const destination = path.join(releaseDir, name);
    await copyFile(source, destination);
    artifacts.push(destination);
  }
  return artifacts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const platform = process.argv[2] ?? process.platform;
  const packageJson = JSON.parse(await readFile(path.join(rootDir, "package.json"), "utf8"));
  const artifacts = await collectDesktopArtifacts({
    rootDir,
    platform,
    version: packageJson.version,
    releaseBuild: process.env.STAY_KEY_RELEASE === "true",
  });
  console.log(`Collected ${artifacts.length} Desktop release artifacts.`);
}
