---
"stay-key": patch
---

Wire the Desktop main process to the shared vault Core. Desktop now creates its authoritative encrypted vault file through a temp file and atomic replace, validates it on restart, and unlocks it with the six-digit PIN or the recovery answer under the shared failure-limit and cooldown rules. Recovery keeps every entry and rewraps the PIN and recovery keys. The unlocked data-encryption key lives only in process memory, so manual lock, idle lock, and OS lock-screen or sleep all clear it; lock state is pushed to the renderer over IPC so the window returns to the unlock route and later operations are rejected. Creating a vault is refused when this computer already has one.