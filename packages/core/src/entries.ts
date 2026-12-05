import type { VaultEntry } from "./vault-types";

export type EntryFields = Pick<VaultEntry, "host" | "username" | "password" | "tags">;
export type EntryDraft = Omit<EntryFields, "tags"> & { tags: string };

export function parseTags(raw: string): string[] {
  return raw.split(/[,，\s]+/).filter(Boolean);
}

export function parseEntryDraft(draft: EntryDraft): EntryFields | undefined {
  const host = draft.host.trim();
  const username = draft.username.trim();
  const { password } = draft;
  if (!host || !username || !password) {
    return undefined;
  }
  return { host, username, password, tags: parseTags(draft.tags) };
}

export function createEntry(
  { host, username, password, tags }: EntryFields,
  updatedAt: string,
  createId: () => string = () => crypto.randomUUID(),
): VaultEntry {
  return { id: createId(), host, username, password, tags, updatedAt };
}

export function addEntry(
  entries: readonly VaultEntry[],
  fields: EntryFields,
  updatedAt: string,
  createId?: () => string,
): VaultEntry[] {
  return [...entries, createEntry(fields, updatedAt, createId)];
}

export function updateEntry(
  entries: readonly VaultEntry[],
  id: string,
  { host, username, password, tags }: EntryFields,
  updatedAt: string,
): VaultEntry[] {
  return entries.map((entry) =>
    entry.id === id ? { ...entry, host, username, password, tags, updatedAt } : entry,
  );
}

export function deleteEntry(entries: readonly VaultEntry[], id: string): VaultEntry[] {
  return entries.filter((entry) => entry.id !== id);
}

export function assertCurrentEntries(
  current: readonly VaultEntry[],
  base: readonly VaultEntry[] | undefined,
): void {
  if (base === undefined) {
    return;
  }
  if (
    base.length !== current.length ||
    !base.every((entry, index) => {
      const latest = current[index];
      return (
        latest !== undefined &&
        entry.id === latest.id &&
        entry.host === latest.host &&
        entry.username === latest.username &&
        entry.password === latest.password &&
        entry.updatedAt === latest.updatedAt &&
        entry.tags.length === latest.tags.length &&
        entry.tags.every((tag, tagIndex) => tag === latest.tags[tagIndex])
      );
    })
  ) {
    throw new Error("保险库条目已更新，请重新操作。");
  }
}
