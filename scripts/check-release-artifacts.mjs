import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const SUPPORTED_PLATFORMS = new Set(["darwin", "win32"]);

function expectedReleaseArtifacts(version, platforms) {
  const artifacts = [`stay-key-${version}.zip`];
  if (platforms.includes("darwin")) {
    artifacts.push(
      `stay-key-desktop-macos-${version}.dmg`,
      `stay-key-desktop-macos-${version}.zip`,
    );
  }
  if (platforms.includes("win32")) {
    artifacts.push(
      `stay-key-desktop-windows-x64-${version}.exe`,
      `stay-key-desktop-windows-x64-${version}.nupkg`,
      `stay-key-desktop-windows-x64-${version}-RELEASES`,
    );
  }
  return artifacts;
}

export async function checkReleaseArtifacts({
  releaseDir,
  version,
  platforms = ["darwin", "win32"],
}) {
  if (
    !Array.isArray(platforms) ||
    platforms.length === 0 ||
    platforms.some((platform) => !SUPPORTED_PLATFORMS.has(platform))
  ) {
    const value = Array.isArray(platforms) ? platforms.join(", ") : String(platforms);
    throw new Error(`Unsupported release artifact platforms: ${value}`);
  }
  const expected = expectedReleaseArtifacts(version, platforms);
  const entries = await readdir(releaseDir, { withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
  const actual = new Set(files);

  const missing = expected.filter((name) => !actual.has(name));
  if (missing.length > 0) {
    throw new Error(
      `Missing release artifacts:\n${missing.map((name) => `  - ${name}`).join("\n")}`,
    );
  }

  const unexpected = files.filter(
    (name) => name.startsWith("stay-key-") && !expected.includes(name),
  );
  if (unexpected.length > 0) {
    throw new Error(`Unexpected release artifacts for ${version}:\n${unexpected.join("\n")}`);
  }

  for (const name of expected) {
    const info = await stat(path.join(releaseDir, name));
    if (!info.isFile() || info.size === 0) {
      throw new Error(`Release artifact is empty: ${name}`);
    }
  }

  return expected;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const packageJson = JSON.parse(await readFile(path.join(rootDir, "package.json"), "utf8"));
  const { values, positionals } = parseArgs({
    options: {
      platforms: { type: "string" },
    },
    allowPositionals: true,
  });
  const version = positionals[0] ?? packageJson.version;
  const platforms = values.platforms?.split(",");
  const artifacts = await checkReleaseArtifacts({
    releaseDir: path.join(rootDir, "release"),
    version,
    platforms,
  });
  const kind = platforms ? "candidate" : "release";
  console.log(`Verified ${artifacts.length} ${kind} artifacts for ${version}.`);
}
