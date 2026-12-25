---
"stay-key": patch
---

Migrate an existing encrypted Extension vault into Desktop on first pairing. The Extension submits its complete `PersistedVault` v1 (never the plaintext entry file), Desktop validates its structure and cipher material, stages it, and only commits after an unlocked user confirms the authoritative source. When both clients already hold a vault, the user chooses extension or Desktop data; the losing encrypted copy is retained as a rollback archive and the Extension keeps its original vault until it observes the committed status.
