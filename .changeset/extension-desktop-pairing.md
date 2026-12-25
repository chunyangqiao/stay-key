---
"stay-key": patch
---

Connect a new Chrome Extension to Desktop with a pairing code. An unpaired installation no longer creates a second authoritative vault: the side panel opens a Desktop connection wizard, the background service worker stores the independent client credential, and it owns the event-stream connection and automatic reconnects. Closing the side panel or restarting the worker restores the authorized connection from Chrome storage, and pairing failures (wrong, expired, or reused code, Desktop unavailable) are reported explicitly.
