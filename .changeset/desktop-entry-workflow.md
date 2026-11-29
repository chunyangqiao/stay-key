---
"stay-key": patch
---

Deliver the full entry workflow and clipboard on Desktop. The shared UI now completes create, edit, delete, search, masking, and copy against the authoritative Desktop vault through the narrow StayKeyClient bridge, with no Node access in the renderer. Copying an account or password writes through the Electron clipboard in the main process and clears it after the vault's configured delay, skipping the clear when the user has copied something else in the meantime; a new copy resets the pending clear. Locked sessions refuse copy requests. Leaving a page or locking the vault discards plaintext drafts and entries from the shared UI, verified by an integration test that runs the renderer client against the real main-process host.