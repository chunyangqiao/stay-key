import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

function expectedReleaseArtifacts(version) {
  return [
    `stay-key-${version}.zip`,
    `stay-key-desktop-macos-${version}.dmg`,
    `stay-key-desktop-macos-${version}.zip`,
    `stay-key-desktop-windows-x64-${version}.exe`,
    `stay-key-desktop-windows-x64-${version}.nupkg`,
    `stay-key-desktop-windows-x64-${version}-RELEASES`,
  ];
}

export async function checkReleaseArtifacts({ releaseDir, version }) {
  const expected = expectedReleaseArtifacts(version);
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
  const version = process.argv[2] ?? packageJson.version;
  const artifacts = await checkReleaseArtifacts({
    releaseDir: path.join(rootDir, "release"),
    version,
  });
  console.log(`Verified ${artifacts.length} release artifacts for ${version}.`);
}
