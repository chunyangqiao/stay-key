import { copyFile, lstat, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { saveEntryFile } from "@stay-key/core";

async function targetExists(file: string): Promise<boolean> {
  const info = await lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") {
      throw error;
    }
    return undefined;
  });
  if (info && !info.isFile()) {
    throw new Error("导出目标必须是普通文件。");
  }
  return info !== undefined;
}

export async function saveDesktopEntryFile(
  file: string,
  contents: string,
  stillCurrent: () => Promise<boolean>,
): Promise<boolean> {
  const exists = await targetExists(file);
  const staging = await mkdtemp(path.join(path.dirname(file), ".stay-key-export-"));
  const next = path.join(staging, "export.json");
  const original = path.join(staging, "original");
  let committed = false;
  let keepOriginal = false;

  try {
    return await saveEntryFile(
      contents,
      {
        isNew: !exists,
        async open() {
          if (exists) {
            await copyFile(file, original);
          }
          return {
            write: (text) => writeFile(next, text, { flag: "wx", mode: 0o600, flush: true }),
            async close() {
              await rename(next, file);
              committed = true;
            },
            abort: () => rm(next, { force: true }),
          };
        },
        async restore() {
          if (committed && exists) {
            // If restoring fails, keep the original bytes available for recovery.
            keepOriginal = true;
            await rename(original, file);
            keepOriginal = false;
          }
        },
        async remove() {
          if (committed) {
            await rm(file);
          }
        },
      },
      stillCurrent,
    );
  } finally {
    if (!keepOriginal) {
      await rm(staging, { recursive: true, force: true });
    }
  }
}
