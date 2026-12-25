import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import { listWorkspacePackages } from "./list-workspace-packages.mjs";

const ROOT_DIR = path.resolve(import.meta.dirname, "..");
const REQUIRED_SCRIPTS = ["build", "test", "typecheck", "lint", "lint:fix", "fmt", "fmt:check"];
const workspacePackages = listWorkspacePackages(ROOT_DIR);
const rootPackage = workspacePackages.find((pkg) => pkg.path === ROOT_DIR);
const applicationPackages = workspacePackages.filter((pkg) =>
  pkg.path.startsWith(`${path.join(ROOT_DIR, "apps")}${path.sep}`),
);
const sharedPackages = workspacePackages.filter((pkg) =>
  pkg.path.startsWith(`${path.join(ROOT_DIR, "packages")}${path.sep}`),
);

async function readPackage(packagePath) {
  return JSON.parse(await readFile(path.join(packagePath, "package.json"), "utf8"));
}

function displayPath(packagePath) {
  return path.relative(ROOT_DIR, packagePath) || ".";
}

test("workspace package discovery includes the root, applications, and shared packages", () => {
  assert.ok(rootPackage);
  assert.ok(applicationPackages.length > 0);
  assert.ok(sharedPackages.length > 0);
});

for (const pkg of [rootPackage, ...applicationPackages].filter(Boolean)) {
  test(`${displayPath(pkg.path)} exposes the workspace task contract`, async () => {
    const packageJson = await readPackage(pkg.path);
    const scripts = packageJson.scripts ?? {};
    for (const script of REQUIRED_SCRIPTS) {
      assert.equal(
        typeof scripts[script],
        "string",
        `${displayPath(pkg.path)} is missing ${script}`,
      );
    }
  });
}

test("root exposes release and workflow guardrails", async () => {
  assert.ok(rootPackage);
  const packageJson = await readPackage(rootPackage.path);
  const scripts = packageJson.scripts ?? {};
  for (const script of ["check:actions", "check:release", "read:desktop-version"]) {
    assert.equal(typeof scripts[script], "string", `package.json is missing ${script}`);
  }
});

test("shared packages remain private and outside npm publication", async () => {
  for (const pkg of sharedPackages) {
    const packageJson = await readPackage(pkg.path);
    assert.equal(packageJson.private, true, `${displayPath(pkg.path)} must stay private`);
  }
});
