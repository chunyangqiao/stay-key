import { createSerialQueue } from "./serial-queue";

import type { UnlockedSessionRecord, VaultSessionStorage } from "@stay-key/core";

/** The unlocked DEK lives only in this closure: never in preferences, logs, or on disk. */
export function createMemorySessionStorage(): VaultSessionStorage {
  let record: UnlockedSessionRecord | undefined;

  return {
    runExclusive: createSerialQueue(),
    async read() {
      return record;
    },
    async write(next) {
      record = next;
    },
    async clear() {
      record = undefined;
    },
  };
}
