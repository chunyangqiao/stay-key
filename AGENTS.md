# Repository-level Agent Guide  
  
## Working Principles  
  
- Think from first principles. Start from real requirements, code facts, and verification results; if the goal is unclear, discuss it with the user first.  
- Treat code, not documentation, as the source of truth. Unless the user explicitly says otherwise, do not read ordinary Markdown just to understand the implementation.  
- Before making code changes, read the relevant code and the most recent constraints, and follow the nearest `AGENTS.md` in the directory tree.  
- Keep changes focused. Do not slip in unrelated refactors along the way.  
- Review changes against [Coding Conventions](docs/engineering/coding-conventions.md).
  
## Checks and builds

- After making code changes, run `pnpm lint:fix` at the repo root (or `pnpm --filter <package> lint:fix`). It also formats the package, so no separate `pnpm fmt` is needed.
- Before finishing, run `pnpm lint` (warnings fail the check) and `pnpm typecheck`.
- `pnpm check:workspace`, `pnpm check:version`, and `pnpm check:actions` verify package registration, product-version drift, and GitHub Actions workflows. CI runs them with the other checks.
- For dependency inspection, use precise package paths, `pnpm why`, or `require.resolve`; avoid recursive listings of `node_modules`.
- CI runs those checks and `pnpm test` on every pull request; the pre-commit hook only formats and lints staged files.
- Run one test file with `pnpm --filter @stay-key/<package> test <path>`; adding `-- --run <path>` re-runs the whole package. Run the full `pnpm test` once before finishing.
- Run long builds unpiped so their progress stays visible; a pipe such as `| tail` buffers everything until the command exits, which reads as a hang.
- Desktop tests and native smoke checks (file dialogs, windows, tray): see [Desktop testing](docs/engineering/desktop-testing.md).
- Extension pairing or first-run changes: the [Extension browser smoke](scripts/test-extension-browser.mjs) runs in CI and can be run locally with `pnpm test:extension:browser` (add `--headless` without a display). It binds `127.0.0.1:58321`, so quit any running Desktop first.
- Sync, migration, or session invalidation changes: read the [sync and session ADR](docs/adr/0008-sync-envelope-and-session-lifetime.md) and start from the [Desktop](apps/desktop/tests/sync-continuous.test.ts) and [Extension](apps/extension/tests/continuous-sync.test.ts) sync tests.
- `electron-forge package` is the release/CI path: verify code changes with the [Desktop verification ladder](docs/engineering/desktop-testing.md) instead of waiting on a stalled Electron download.

## Environment Requirements

- Node.js >=22.13.0 (the minimum declared by `@electron-forge/cli` 8 `engines.node`). The pnpm version is pinned by `packageManager` in `package.json`.
- `electron-forge package` downloads the Electron binary while its spinner reads `Copying files`, so a stall there is the network rather than disk. On a slow GitHub link, build with `ELECTRON_MIRROR=https://cdn.npmmirror.com/binaries/electron/`.

## Project Map

Stay Key is a pnpm workspace (`apps/*`, `packages/*`). The root `stay-key` package is the product version anchor: Changesets keeps it, `@stay-key/core`, `@stay-key/ui`, `@stay-key/protocol`, `@stay-key/assets`, `@stay-key/extension`, and `@stay-key/desktop` in one `fixed` group. Package boundaries are in `docs/adr/0006-monorepo-package-boundaries.md`; `pnpm-workspace.yaml` is the authoritative package list.

- `packages/core` (`@stay-key/core`) holds the platform-independent vault v1 schema, crypto, and `createVaultService(storage)`. It must not import Chrome, DOM, or Electron APIs; clients inject a `VaultStorage` adapter. Its tests run in Node.
- `packages/ui` (`@stay-key/ui`) holds the platform-neutral `StayKeyClient` contract and shared business pages. It must not import Chrome, Electron, or platform global APIs; hosts inject a client implementation. Its tests run in jsdom.
- `packages/protocol` (`@stay-key/protocol`) holds the versioned sync envelope schema, the runtime protocol-error model, and the transport contract shared by the Desktop service and the Extension client. It must not import Chrome, DOM, or Electron APIs; its tests run in Node.
- `packages/assets` (`@stay-key/assets`) holds the single copy of shared brand and static source assets (icons). It contains no code and no platform URLs; hosts copy or bundle the files at build time and inject runtime URLs into `ui` through `appInfo`.
- `apps/extension` (`@stay-key/extension`) is the Manifest V3 Chrome extension. Paths below are relative to it.
  - `src/sidepanel` is the side panel for managing vault entries.
  - `src/background` is the service worker for session and messaging.
  - `src/shared` holds modules used by more than one context, including the Chrome storage adapter that binds `@stay-key/core` (`src/shared/vault`).
  - `tests/` holds every Vitest file. Name a file `*.test.ts` and import the module under test with a relative path into `src/`.
- `apps/desktop` (`@stay-key/desktop`) is the Electron Forge Vite app. Paths below are relative to it.
  - `src/main` owns the window, tray lifecycle, the request host behind `ipcMain`, and the loopback sync service.
  - `src/preload` exposes only the narrow `stayKey` bridge; the renderer runs sandboxed with `contextIsolation` and no Node integration.
  - `src/renderer` mounts the shared UI and implements `StayKeyClient` over that bridge.
  - `src/shared` holds the request/response contract that main, preload, and renderer all import. It must not import Electron or Node APIs.
  - `tests/` holds every Vitest file, named `*.test.ts` or `*.test.tsx`, importing through the `@/` alias. Node tests run in the main tsconfig project; `.tsx` integration tests run in jsdom under `tsconfig.integration.json`.

Sidepanel does not import `src/background`. Put a module that more than one context imports in `src/shared`. Files under `src/` prefer the `@/` alias for project imports; import shared vault code from `@stay-key/core`, not by copying it. Consume workspace packages through their declared exports (package imports or `import.meta.resolve`), never by hardcoding `node_modules` paths.

## User-State Safety  
  
- Tests run only against a temporary directory, so the developer's private data stays inaccessible: credentials, tokens, keychain items, transcripts, provider config, and project settings.  
  
  
## Commit Guidelines

- When committing, do not add any co-author attribution, and do not reveal the identity of the agent in commit messages, PR descriptions, or any explanatory text.
- Start the commit message with a Conventional Commits type: `feat`, `fix`, `build`, `chore`, `ci`, `docs`, `style`, `refactor`, `perf`, or `test`. Use `feat` for a new feature and `fix` for a bug fix.

## Release

`main` publishes the stable GitHub Release. Feature-branch pushes do not publish. Read `docs/engineering/release.md` before adding a changeset, changing the package version, editing `.github/workflows/release.yml`, or changing the manifest version in `manifest.config.ts`. The root `package.json` is the product-version source; verify changes with `pnpm check:version` and release artifacts with `pnpm check:release`.

- Ship a change with `pnpm exec changeset` on the feature branch. Leave the version bump to CI.

## Agent skills

### Issue tracker

Issues and specs live as GitHub issues in `chunyangqiao/stay-key`. Read `docs/agents/issue-tracker.md` before reading, creating, or editing an issue; it has the working `gh` commands (for example `gh issue view <number> --json number,title,body,labels,comments`).

### Triage labels

Five canonical roles, each label string equal to its name: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
