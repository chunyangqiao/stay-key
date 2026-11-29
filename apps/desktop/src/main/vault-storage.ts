import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";

import { persistedVaultSchema } from "@stay-key/core";

import { createSerialQueue } from "./serial-queue";

import type { PersistedVault, VaultStorage } from "@stay-key/core";

const CORRUPT_VAULT = "保险库文件已损坏，无法读取。";

export function createFileVaultStorage(filePath: string): VaultStorage {
  const tempPath = `${filePath}.tmp`;
  const serialize = createSerialQueue();

  async function replace(vault: PersistedVault): Promise<void> {
    try {
      await mkdir(path.dirname(filePath), { recursive: true });
      const handle = await open(tempPath, "w", 0o600);
      try {
        await handle.writeFile(JSON.stringify(vault), "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(tempPath, filePath);
    } catch (error) {
      await rm(tempPath, { force: true });
      throw error;
    }
  }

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
      return serialize(() => replace(vault));
    },
    clear() {
      return serialize(() => rm(filePath, { force: true }));
    },
  };
}
