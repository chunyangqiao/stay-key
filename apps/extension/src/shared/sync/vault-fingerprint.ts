import type { PersistedVault } from "@stay-key/core";

export function vaultFingerprint(vault: PersistedVault): string {
  return JSON.stringify(vault, (_key, value: unknown) =>
    typeof value === "object" && value !== null && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value).sort(([left], [right]) => left.localeCompare(right)),
        )
      : value,
  );
}
