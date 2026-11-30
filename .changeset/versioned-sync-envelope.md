---
"stay-key": patch
---

Add the private `@stay-key/protocol` package with a versioned `SyncEnvelope v1` schema and a runtime protocol-error model, so the Desktop service and Extension client share one validated encrypted snapshot contract. Unknown envelope and vault fields are rejected, and an unsupported vault format version returns `vault-version-incompatible` instead of being treated as malformed data.
