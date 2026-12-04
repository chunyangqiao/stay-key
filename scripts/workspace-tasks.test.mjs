import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

const ROOT_DIR = path.resolve(import.meta.dirname, "..");
const REQUIRED_SCRIPTS = ["build", "test", "typecheck", "lint", "lint:fix", "fmt", "fmt:check"];

async function readScripts(relativePath) {
  const packageJson = JSON.parse(await readFile(path.join(ROOT_DIR, relativePath), "utf8"));
  return packageJson.scripts ?? {};
}

for (const relativePath of [
  "package.json",
  "apps/desktop/package.json",
  "apps/extension/package.json",
]) {
  test(`${relativePath} exposes the workspace task contract`, async () => {
    const scripts = await readScripts(relativePath);
    for (const script of REQUIRED_SCRIPTS) {
      assert.equal(typeof scripts[script], "string", `${relativePath} is missing ${script}`);
    }
  });
}

test("root exposes release and workflow guardrails", async () => {
  const scripts = await readScripts("package.json");
  for (const script of ["check:actions", "check:release", "read:desktop-version"]) {
    assert.equal(typeof scripts[script], "string", `package.json is missing ${script}`);
  }
});

test("shared packages remain private and outside npm publication", async () => {
  for (const relativePath of [
    "packages/assets/package.json",
    "packages/core/package.json",
    "packages/protocol/package.json",
    "packages/ui/package.json",
  ]) {
    const packageJson = JSON.parse(await readFile(path.join(ROOT_DIR, relativePath), "utf8"));
    assert.equal(packageJson.private, true, `${relativePath} must stay private`);
  }
});
