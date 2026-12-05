# Release

`main` publishes one stable dual-client release. The packages stay private, so the release is the GitHub Release and its artifacts, not an npm publish.

The root `stay-key` package owns the product version and the root `CHANGELOG.md`. All packages in its `fixed` group in [`.changeset/config.json`](../../.changeset/config.json), including `@stay-key/core`, `@stay-key/ui`, `@stay-key/protocol`, `@stay-key/assets`, `@stay-key/extension`, and `@stay-key/desktop`, share that version. Write changesets against `"stay-key"`. `pnpm check:workspace` fails when a workspace package is missing from that group or is not private; `pnpm check:version` fails when any package drifts from the root version. CI runs both checks.

`.github/workflows/release.yml` is the source of truth for the job. This document is the contract around that job.

## When a release happens

Publish from a push to `main`.

A release runs when a changeset markdown file other than `README.md` sits directly in `.changeset/`. Add that file on the feature branch with `pnpm exec changeset`, and merge it with the change. When the interactive CLI is unavailable, write `.changeset/<name>.md` directly: YAML frontmatter with `"stay-key": patch` (or `minor`/`major`), then a prose paragraph describing the change. A push with no pending changeset succeeds and leaves the Release list unchanged. The baseline `0.1.0` is not a GitHub Release.

`changeset version` on the release branch updates the `package.json` files for the packages in that fixed group and writes the release notes to the root `CHANGELOG.md`. Leave that bump to CI.

## What CI publishes

The workflow checks out the branch tip, runs `changeset version`, verifies the candidate, and commits the version bump as `chore: version packages`. It then builds the Extension and both Desktop targets in parallel. The publish job runs only after every build succeeds, validates the complete artifact set, and creates GitHub Release `v<version>` with all files. The release notes are the new `CHANGELOG.md` section.

`release/` stays untracked. A complete release contains:

- `stay-key-<version>.zip`
- `stay-key-desktop-macos-<version>.dmg`
- `stay-key-desktop-macos-<version>.zip`
- `stay-key-desktop-windows-x64-<version>.exe`
- `stay-key-desktop-windows-x64-<version>.nupkg`
- `stay-key-desktop-windows-x64-<version>-RELEASES`

`pnpm check:release` verifies that exact set and rejects missing, empty, stale, or mixed-version files. Before upload, the macOS job verifies the app signature and notarization staple with `codesign`, `stapler`, and `spctl`. The Windows job verifies both the installer and application executable with `Get-AuthenticodeSignature`, silently installs the Squirrel package on the clean runner, verifies the installed executable, and launches it with a disposable profile. `pnpm check:actions` statically validates the workflow files in CI.

Use the subject `chore: version packages` only for that CI commit. When that commit is already on the branch and its Release is missing, the workflow builds and publishes that version instead of bumping again.

Keep `privatePackages.version` in `.changeset/config.json` set to `true`. With it off, changesets skips versioning the private packages.

## Candidate verification

`.github/workflows/release-candidate.yml` is a manual `workflow_dispatch` check for a branch or commit before publication. It applies pending changesets without committing them, runs the same repository checks, builds the Extension and signed/notarized macOS Desktop artifacts, and uses the shared macOS verification action to check `codesign`, `stapler`, Gatekeeper, and the packaged version. The final job downloads the Actions artifacts, validates the three-file Extension/macOS candidate set with `--platforms darwin`, mounts the DMG, extracts the ZIP, and launches the app from each final downloaded artifact with a disposable profile.

The candidate workflow has read-only repository permissions and never creates a GitHub Release. It skips Windows and cannot satisfy the formal six-artifact release gate.

GitHub exposes `workflow_dispatch` only after the workflow exists on the default branch. Land the candidate workflow and its guardrails on `main` without a pending changeset first, so the formal Release job skips publication, then dispatch the candidate workflow for the feature ref. Do not merge the pending release changeset until candidate verification passes.

## Chrome manifest version

Chrome accepts one to four dot-separated integers in `version`, and each integer is from 0 through 65535. `apps/extension/manifest.config.ts` reads the root product version, stores it in `version_name`, and derives `version` through the shared `scripts/chrome-extension-version.mjs` helper:

- `0.2.0` stays `0.2.0`.
- `0.2.0-beta.1` becomes `0.2.0.2`.

The Extension build verifies the emitted manifest against the root version. The settings screens show `version_name`, so the UI shows the changesets version.

## Desktop version and signing

`apps/desktop/forge.config.ts` passes the root product version to Electron Packager as `appVersion`, which becomes the packaged app version and `app.getVersion()` result. Local `pnpm --filter @stay-key/desktop make` builds are unsigned and mark the app, DMG/ZIP, and Squirrel installer as `Stay Key (Unsigned)`; the Windows Squirrel package uses `stay-key-unsigned`. The release collector requires `STAY_KEY_RELEASE=true` and rejects any `(Unsigned)` output, so local builds cannot enter the formal artifact set.

Formal Release jobs set `STAY_KEY_RELEASE=true`. On macOS, Forge requires `MACOS_SIGNING_IDENTITY` and `MACOS_NOTARY_PROFILE`; the workflow imports `MACOS_CERTIFICATE_BASE64` with `MACOS_CERTIFICATE_PASSWORD`, creates a temporary keychain, and stores notarization credentials from `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, and `APPLE_TEAM_ID`. On Windows, Forge requires `WINDOWS_CERTIFICATE_FILE` and `WINDOWS_CERTIFICATE_PASSWORD`; the workflow decodes `WINDOWS_CERTIFICATE_BASE64` into a temporary PFX file. Missing credentials fail the build before publication.
