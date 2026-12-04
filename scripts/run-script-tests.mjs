import { spawnSync } from "node:child_process";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const scriptsDir = path.join(rootDir, "scripts");
const testFiles = (await readdir(scriptsDir))
  .filter((name) => name.endsWith(".test.mjs"))
  .sort()
  .map((name) => path.join(scriptsDir, name));

if (testFiles.length === 0) {
  throw new Error("No script tests found.");
}

const result = spawnSync(process.execPath, ["--test", ...testFiles], {
  cwd: rootDir,
  stdio: "inherit",
});
if (result.error) {
  throw result.error;
}
process.exitCode = result.status ?? 1;
