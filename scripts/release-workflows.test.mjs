import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const candidate = await readFile(
  path.join(rootDir, ".github/workflows/release-candidate.yml"),
  "utf8",
);
const release = await readFile(path.join(rootDir, ".github/workflows/release.yml"), "utf8");
const macosVerification = await readFile(
  path.join(rootDir, ".github/actions/verify-macos-app/action.yml"),
  "utf8",
);

test("candidate release workflow is manual, read-only, and cannot publish", () => {
  assert.match(candidate, /^on:\n  workflow_dispatch:/m);
  assert.match(candidate, /^permissions:\n  contents: read/m);
  assert.doesNotMatch(
    candidate,
    /contents: write|gh release|git push|desktop-windows|windows-latest|WINDOWS_CERTIFICATE/,
  );
  assert.equal((candidate.match(/persist-credentials: false/g) ?? []).length, 4);
});

test("candidate and formal releases share macOS app verification", () => {
  const actionReference = "uses: ./.github/actions/verify-macos-app";
  assert.ok(candidate.includes(actionReference));
  assert.ok(release.includes(actionReference));
  assert.match(candidate, /STAY_KEY_RELEASE: "true"/);
  for (const check of [
    "codesign --verify",
    "xcrun stapler validate",
    "spctl --assess",
    "read-packaged-app-version.mjs",
    "Contents/MacOS/stay-key",
    "--user-data-dir",
  ]) {
    assert.ok(macosVerification.includes(check), `Missing macOS verification: ${check}`);
  }
});

test("candidate verifies and launches apps from the downloaded DMG and ZIP", () => {
  const verifyJob = candidate.slice(candidate.indexOf("\n  verify:"));
  assert.match(verifyJob, /runs-on: macos-latest/);
  assert.match(verifyJob, /check-release-artifacts\.mjs .*--platforms darwin/);
  assert.match(verifyJob, /hdiutil attach/);
  assert.match(verifyJob, /unzip -q/);
  assert.match(verifyJob, /Verify and launch app from downloaded DMG/);
  assert.match(verifyJob, /Verify and launch app from downloaded ZIP/);
  assert.equal((verifyJob.match(/launch: "true"/g) ?? []).length, 2);
  assert.match(verifyJob, /Detach downloaded DMG/);
  assert.match(verifyJob, /if: always\(\)/);
});

test("formal release keeps the three-artifact macOS gate and publication step", () => {
  assert.match(
    release,
    /check-release-artifacts\.mjs "\$\{\{ needs\.prepare\.outputs\.version \}\}"/,
  );
  assert.doesNotMatch(release, /--platforms/);
  assert.doesNotMatch(release, /desktop-windows|windows-latest|WINDOWS_CERTIFICATE/);
  assert.match(release, /needs: \[prepare, extension, desktop-macos\]/);
  assert.match(release, /gh release create/);
});
