---
"stay-key": patch
---

Deliver Desktop pairing codes with OS-protected client credentials. Desktop generates a short-lived, single-use pairing code that is unrelated to the PIN; the loopback sync service exchanges it for an independent client token and now requires that token for envelope reads, writes, and the event stream. Paired credentials are encrypted with Electron safeStorage and pairing is blocked when no OS credential store is available. Expired, reused, or unknown codes and unknown tokens never reach the vault, and locking Desktop clears any pending code.
