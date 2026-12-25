import { saveEntryFile } from "@stay-key/core";

type JsonPickerType = {
  description: string;
  accept: Record<string, string[]>;
};

type SavePicker = {
  showSaveFilePicker?: (options?: {
    suggestedName?: string;
    types?: JsonPickerType[];
  }) => Promise<FileSystemFileHandle>;
};

type PickerWindow = Window & {
  showOpenFilePicker?: (options?: {
    multiple?: boolean;
    types?: JsonPickerType[];
  }) => Promise<FileSystemFileHandle[]>;
  showSaveFilePicker?: (options?: {
    suggestedName?: string;
    types?: JsonPickerType[];
  }) => Promise<FileSystemFileHandle>;
};

const jsonPickerType: JsonPickerType = {
  description: "JSON",
  accept: { "application/json": [".json"] },
};

function isFileCreatedForThisSave(
  file: File,
  pickerStartedAt: number,
  suggestedName: string,
): boolean {
  return (
    file.size === 0 &&
    file.lastModified >= pickerStartedAt &&
    (file.name === suggestedName || file.lastModified > pickerStartedAt)
  );
}

function canRemove(
  handle: FileSystemFileHandle,
): handle is FileSystemFileHandle & { remove(): Promise<void> } {
  return "remove" in handle && typeof handle.remove === "function";
}

function isPickerAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

export async function readEntryFile(): Promise<string> {
  const picker: PickerWindow = window;
  if (typeof picker.showOpenFilePicker !== "function") {
    throw new Error("Open picker is unavailable");
  }

  const [handle] = await picker.showOpenFilePicker({
    multiple: false,
    types: [jsonPickerType],
  });
  const file = await handle.getFile();
  return file.text();
}

export async function writeEntryFile(
  contents: string,
  stillCurrent: () => boolean | Promise<boolean>,
  picker: SavePicker | Window,
): Promise<boolean> {
  if (!(await stillCurrent())) {
    return false;
  }
  if (!("showSaveFilePicker" in picker) || typeof picker.showSaveFilePicker !== "function") {
    throw new Error("Save picker is unavailable");
  }

  let handle: FileSystemFileHandle;
  const pickerStartedAt = Date.now();
  const suggestedName = `stay-key-entries-${String(pickerStartedAt)}-${crypto.randomUUID().slice(0, 8)}.json`;
  try {
    handle = await picker.showSaveFilePicker({
      suggestedName,
      types: [jsonPickerType],
    });
  } catch (error) {
    if (isPickerAbort(error) || !(await stillCurrent())) {
      return false;
    }
    throw error;
  }

  const existing = await handle.getFile();
  const previous = await existing.arrayBuffer();

  return saveEntryFile(
    contents,
    {
      isNew: isFileCreatedForThisSave(existing, pickerStartedAt, suggestedName),
      open: () => handle.createWritable(),
      async restore() {
        const restoring = await handle.createWritable();
        await restoring.write(previous);
        await restoring.close();
      },
      async remove() {
        if (!canRemove(handle)) {
          throw new Error("Save picker cannot remove an unfinished entry file");
        }
        await handle.remove();
      },
    },
    stillCurrent,
  );
}
