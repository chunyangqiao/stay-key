# Release

`main` publishes the stable extension. The packages stay private, so the release is the GitHub Release and its zip, not an npm publish.

The root `stay-key` package owns the product version and the root `CHANGELOG.md`. All packages in its `fixed` group in [`.changeset/config.json`](../../.changeset/config.json), including `@stay-key/core`, `@stay-key/ui`, `@stay-key/protocol`, and `@stay-key/extension`, share that version. Write changesets against `"stay-key"`. `pnpm check:workspace` fails when a workspace package is missing from that group; CI runs it.

`.github/workflows/release.yml` is the source of truth for the job. This document is the contract around that job.

## When a release happens

Publish from a push to `main`.

A release runs when a changeset markdown file other than `README.md` sits directly in `.changeset/`. Add that file on the feature branch with `pnpm exec changeset`, and merge it with the change. When the interactive CLI is unavailable, write `.changeset/<name>.md` directly: YAML frontmatter with `"stay-key": patch` (or `minor`/`major`), then a prose paragraph describing the change. A push with no pending changeset succeeds and leaves the Release list unchanged. The baseline `0.1.0` is not a GitHub Release.

`changeset version` on the release branch updates the `package.json` files for the packages in that fixed group and writes the release notes to the root `CHANGELOG.md`. Leave that bump to CI.

## What CI publishes

The workflow checks out the branch tip, runs `changeset version`, then `pnpm build`. `pnpm build` runs in every workspace package. The extension build writes the zip to `release/stay-key-<version>.zip` at the repo root, and that directory stays untracked. CI commits the version bump as `chore: version packages`, fast-forwards it to the same branch, then creates GitHub Release `v<version>` with the zip. The release notes are the new `CHANGELOG.md` section.

Use the subject `chore: version packages` only for that CI commit. When that commit is already on the branch and its Release is missing, the workflow builds and publishes that version instead of bumping again.

Keep `privatePackages.version` in `.changeset/config.json` set to `true`. With it off, changesets skips versioning the private packages.

## Chrome manifest version

Chrome accepts one to four dot-separated integers in `version`, and each integer is from 0 through 65536. `apps/extension/manifest.config.ts` stores the changesets version in `version_name` and derives `version` from it:

- `0.1.1` stays `0.1.1`.

The settings screens show `version_name`, so the UI shows the changesets version.
