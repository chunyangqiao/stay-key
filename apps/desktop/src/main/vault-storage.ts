import { readFile, rm } from "node:fs/promises";

import { persistedVaultSchema } from "@stay-key/core";

import { writeFileAtomic } from "./atomic-file";
import { createSerialQueue } from "./serial-queue";

import type { VaultStorage } from "@stay-key/core";

const CORRUPT_VAULT = "保险库文件已损坏，无法读取。";

export function createFileVaultStorage(filePath: string): VaultStorage {
  const serialize = createSerialQueue();

  return {
    async read() {
      let contents: string;
      try {
        contents = await readFile(filePath, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          return undefined;
        }
        throw error;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(contents);
      } catch {
        throw new Error(CORRUPT_VAULT);
      }
      const vault = persistedVaultSchema.safeParse(parsed);
      if (!vault.success) {
        throw new Error(CORRUPT_VAULT);
      }
      return vault.data;
    },
    write(vault) {
      return serialize(() => writeFileAtomic(filePath, JSON.stringify(vault)));
    },
    clear() {
      return serialize(() => rm(filePath, { force: true }));
    },
  };
}
