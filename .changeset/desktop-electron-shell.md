---
"stay-key": patch
---

Add the Electron Forge Vite Desktop shell: separate main, preload, and renderer bundles, a sandboxed renderer that reaches the host only through a single preload request bridge, and a menu-bar/tray lifecycle where closing the window keeps the process alive until an explicit Quit. Shared icons resolve against the dev server and the packaged file URL. Vault commands report that Desktop vault storage is not wired up yet rather than fabricating state.