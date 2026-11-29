type EntryFileWriter = {
  write(contents: string): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
};

/** A selected destination with its original contents already captured by the adapter. */
export type EntryFileSaveTarget = {
  isNew: boolean;
  open(): Promise<EntryFileWriter>;
  restore(): Promise<void>;
  remove(): Promise<void>;
};

/** Returns false on session invalidation, after removing a new file or restoring an existing one. */
export async function saveEntryFile(
  contents: string,
  target: EntryFileSaveTarget,
  stillCurrent: () => boolean,
): Promise<boolean> {
  let writer: EntryFileWriter | undefined;
  try {
    if (stillCurrent()) {
      writer = await target.open();
      if (stillCurrent()) {
        await writer.write(contents);
        if (stillCurrent()) {
          await writer.close();
          writer = undefined;
          if (stillCurrent()) {
            return true;
          }
        }
      }
    }
  } catch (error) {
    try {
      await writer?.abort();
    } catch {
      // Restoring the original contents is still required if abort fails.
    }
    await rollbackEntryFile(target, !stillCurrent());
    throw error;
  }

  try {
    await writer?.abort();
  } finally {
    await rollbackEntryFile(target, true);
  }
  return false;
}

function rollbackEntryFile(target: EntryFileSaveTarget, sessionEnded: boolean): Promise<void> {
  return sessionEnded && target.isNew ? target.remove() : target.restore();
}
