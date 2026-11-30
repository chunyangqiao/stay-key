---
"stay-key": patch
---

Host the Desktop sync service on the loopback interface. The Electron main process now reads and commits the encrypted `SyncEnvelope` with compare-and-swap sync revisions, atomically replaces the authoritative vault file, reports the protocol version for handshakes, and broadcasts revision events over a WebSocket so other clients can refresh. Sync keeps working while the Desktop UI is locked, and the service never receives or decrypts a PIN, recovery answer, DEK, entry, or password.
