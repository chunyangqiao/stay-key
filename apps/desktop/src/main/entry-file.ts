import {
  copyFile,
  link,
  lstat,
  mkdtemp,
  open,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

import { saveEntryFile } from "@stay-key/core";

import type { BigIntStats } from "node:fs";

function sameFile(left: BigIntStats, right: BigIntStats): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

function hasFileErrorCode(error: unknown, ...codes: string[]): boolean {
  return error instanceof Error && "code" in error && codes.some((code) => code === error.code);
}

async function resolveExportPath(file: string, userDataDir: string): Promise<string> {
  const directory = await realpath(path.dirname(file));
  const userData = await stat(userDataDir, { bigint: true });

  // Compare directory identities so symlinks and case-insensitive paths cannot bypass this check.
  for (let ancestor = directory; ; ancestor = path.dirname(ancestor)) {
    if (sameFile(await stat(ancestor, { bigint: true }), userData)) {
      throw new Error("不能将条目文件导出到应用数据目录。");
    }
    if (ancestor === path.dirname(ancestor)) {
      return path.join(directory, path.basename(file));
    }
  }
}

function statTarget(file: string): Promise<BigIntStats | undefined> {
  return lstat(file, { bigint: true }).catch((error: unknown) => {
    if (!hasFileErrorCode(error, "ENOENT")) {
      throw error;
    }
    return undefined;
  });
}

export async function saveDesktopEntryFile(
  selectedPath: string,
  userDataDir: string,
  contents: string,
  stillCurrent: () => Promise<boolean>,
): Promise<boolean> {
  const file = await resolveExportPath(selectedPath, userDataDir);
  const destination = await statTarget(file);
  if (destination && !destination.isFile()) {
    throw new Error("导出目标必须是普通文件。");
  }
  const exists = destination !== undefined;
  const staging = await mkdtemp(path.join(path.dirname(file), ".stay-key-export-"));
  const next = path.join(staging, "export.json");
  const original = path.join(staging, "original");
  let committed = false;
  let keepOriginal = false;
  let createdFile: BigIntStats | undefined;

  async function publishNewFile(): Promise<void> {
    const staged = await lstat(next, { bigint: true });
    try {
      await link(next, file);
      createdFile = staged;
      return;
    } catch (error) {
      if (!hasFileErrorCode(error, "EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS")) {
        throw error;
      }
    }

    // Filesystems without hard links still need an exclusive create, never an overwrite.
    const output = await open(file, "wx", 0o600);
    try {
      createdFile = await output.stat({ bigint: true });
      await output.writeFile(contents, "utf8");
      await output.sync();
    } finally {
      await output.close();
    }
  }

  async function removeNewFile(): Promise<void> {
    if (createdFile) {
      const current = await statTarget(file);
      if (current && sameFile(current, createdFile)) {
        await rm(file, { force: true });
      }
    }
  }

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
              if (exists) {
                await rename(next, file);
                committed = true;
                return;
              }
              try {
                await publishNewFile();
              } catch (error) {
                if (hasFileErrorCode(error, "EEXIST")) {
                  throw new Error("保存位置已出现同名文件，请重新选择。", { cause: error });
                }
                throw error;
              }
            },
            abort: () => rm(next, { force: true }),
          };
        },
        async restore() {
          if (!exists) {
            await removeNewFile();
          } else if (committed) {
            // If restoring fails, keep the original bytes available for recovery.
            keepOriginal = true;
            await rename(original, file);
            keepOriginal = false;
          }
        },
        remove: removeNewFile,
      },
      stillCurrent,
    );
  } finally {
    if (!keepOriginal) {
      await rm(staging, { recursive: true, force: true });
    }
  }
}
