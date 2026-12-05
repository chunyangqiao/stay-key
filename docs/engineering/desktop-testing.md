# Desktop testing

## Host and renderer

Use the [Desktop test helpers](../../apps/desktop/tests/helpers.ts) for an isolated host and, when needed, a loopback IPC bridge. Keep the synthetic vault in a temporary profile and put selected input/output files outside that profile. During red/green loops, run the focused Vitest file and the Desktop typecheck: Vitest can pass a test that uses an API outside the TypeScript project's configured `lib`.

```sh
pnpm --filter @stay-key/desktop test tests/entry-file.test.ts
pnpm --filter @stay-key/desktop typecheck
```

For file failures and races, use real files in a temporary directory. Inject the failure, lock, or competing write at the relevant I/O call instead of sleeping. Use `vi.mock("node:fs/promises", { spy: true })` with `vi.importActual` for the real implementation; the ESM namespace exports cannot be patched directly with `vi.spyOn`. See the [entry-file tests](../../apps/desktop/tests/entry-file.test.ts) and the [entry-file invariants](../adr/0001-plaintext-entry-file.md).

## Verification ladder

Run the cheapest check that covers the change, then widen:

1. The focused Vitest files and the affected package's typecheck, for example `pnpm --filter @stay-key/desktop test tests/sync-service.test.ts` and `pnpm --filter @stay-key/desktop typecheck`.
2. Main or preload changes: build that Vite target directly, for example `cd apps/desktop && pnpm exec vite build --config vite.main.config.ts`. Delete `apps/desktop/dist` afterwards.
3. The repository gates: `pnpm lint`, `pnpm typecheck`, `pnpm test`.
4. Packaged output only when the artifact itself is the deliverable. `electron-forge package` downloads the Electron binary while its spinner reads `Copying files`; on a slow link set `ELECTRON_MIRROR=https://cdn.npmmirror.com/binaries/electron/` and bound the wait. CI's `pnpm build` covers the release path.

### Packaged app version

Read the version from the packaged `app.asar` in memory:

```sh
pnpm read:desktop-version "apps/desktop/out/Stay Key (Unsigned)-darwin-arm64/Stay Key (Unsigned).app"
```

The helper accepts either an `.asar` archive or a packaged app directory. It never extracts files into the working tree, so it cannot overwrite repository manifests.

## Native smoke checks

Smoke-test native file dialogs, window behavior, and the tray in a real Electron process. Start a disposable profile and use synthetic data only:

```sh
profile=$(mktemp -d)
pnpm --filter @stay-key/desktop dev -- --user-data-dir="$profile"
```

Confirm the app starts with a fresh profile before testing. Use the `electron` skill for renderer automation; run the workspace-installed CLI with `pnpm exec agent-browser` when using CDP. CDP does not expose OS file dialogs; use native UI interaction for those. For entry files, verify that Open appears, Save appears only after the plaintext warning, and Cancel returns to Settings. Leave validation, merge behavior, file bytes, and rollback to the automated tests. Stop the test app and remove its disposable profile when finished.

## Dual-client acceptance

Build both clients with `pnpm build`. Use the current packaged Desktop and load
`apps/extension/dist` unpacked from `chrome://extensions` in a disposable Chrome
profile. Use a throwaway OS account or VM for native Keychain, clipboard, and
lock-screen checks; disposable app profiles alone do not isolate those system
services. Start with no other Desktop listening on `127.0.0.1:58321`. Use
synthetic PINs, answers, and entries; save plaintext exports to the test directory
outside both profiles.

1. Create a vault in Desktop. In **Settings → Connected devices**, generate a
   pairing code. Connect the fresh Extension, verify it stays locked, then
   unlock both clients with the same PIN. Create, search, edit, and delete
   synthetic entries from each client and verify the other sees each change.
2. In each client, copy an account and a password, verify the configured clear
   delay, then copy a different value before expiry and verify it is not cleared.
   Export a JSON entry file and import it on the other client, checking that
   duplicates are skipped. Leave an import confirmation open, create a distinct
   entry on the other client, and then confirm: the stale import must be rejected
   without losing the new entry. Reopen the import and verify both entries survive.
3. Lock each client independently. Recover with the answer, set a new PIN, and
   verify the other client locks and requires the new PIN without losing entries.
   Close and reopen the Chrome side panel and the Desktop window to check that
   the background connection and tray service survive.
4. Quit Desktop completely. Verify the Extension can unlock and read its cache
   but cannot add, edit, delete, import, or change security settings. Restart
   Desktop, verify writes resume, then revoke the Extension in **Connected
   devices**. It should return to pairing without exposing the old cache.
5. Repeat first pairing in a fresh Extension profile with a genuine encrypted
   v1 vault and a nonempty Desktop vault. Verify Desktop asks which source to
   keep; run each choice from fresh profiles and verify there is no silent merge
   or overwrite. See the [v1 fixture](../../packages/core/tests/v1-vault.fixture.ts)
   and [migration tests](../../apps/extension/tests/desktop-migration.test.ts)
   for a synthetic vault and the expected rollback state.

Use the [Desktop protocol tests](../../apps/desktop/tests/sync-service.test.ts)
and [Extension sync tests](../../apps/extension/tests/continuous-sync.test.ts)
for repeatable stale-write, incompatible-protocol, and authentication-revision
checks rather than trying to reproduce races with manual timing. Unsigned local
packages prove the build, not the release. For final sign-off, check all
same-version artifacts and verify the signed installers as described in
[Release](release.md).
