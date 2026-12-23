import { createEntry } from "./entries";

import type { EntryFields } from "./entries";
import type { VaultEntry } from "./vault-types";

const ENTRY_FILE_VERSION = 1;

export type EntryFileIssue = "invalid-json" | "unsupported-version" | "missing-fields" | "bad-tags";

type ParseEntryFileResult =
  | { ok: true; entries: EntryFields[] }
  | { ok: false; issue: EntryFileIssue };

export type ImportPlan = {
  added: number;
  skipped: number;
  entries: VaultEntry[];
};

export function serializeEntryFile(entries: readonly VaultEntry[]): string {
  const file = {
    version: ENTRY_FILE_VERSION,
    entries: entries
      .filter((entry) => !isBlankEntry(entry.host, entry.username, entry.password))
      .map((entry) => ({
        host: entry.host,
        username: entry.username,
        password: entry.password,
        tags: entry.tags,
      })),
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}

export function parseEntryFile(raw: string): ParseEntryFileResult {
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, issue: "invalid-json" };
  }

  if (!isRecord(parsed)) {
    return { ok: false, issue: "invalid-json" };
  }
  if (parsed.version !== ENTRY_FILE_VERSION) {
    return { ok: false, issue: "unsupported-version" };
  }
  if (!Array.isArray(parsed.entries)) {
    return { ok: false, issue: "invalid-json" };
  }

  const entries: EntryFields[] = [];
  for (const item of parsed.entries) {
    const parsedEntry = parseEntry(item);
    if (!parsedEntry.ok) {
      return parsedEntry;
    }
    if (!parsedEntry.entry) {
      continue;
    }
    entries.push(parsedEntry.entry);
  }
  return { ok: true, entries };
}

export function planImport(
  existing: readonly VaultEntry[],
  incoming: readonly EntryFields[],
  now: string,
  createId?: () => string,
): ImportPlan {
  const seen = new Set<string>();
  for (const entry of existing) {
    seen.add(entryIdentity(entry));
  }

  const entries = [...existing];
  let added = 0;
  let skipped = 0;
  for (const entry of incoming) {
    if (isBlankEntry(entry.host, entry.username, entry.password)) {
      continue;
    }
    const key = entryIdentity(entry);
    if (seen.has(key)) {
      skipped += 1;
      continue;
    }
    seen.add(key);
    added += 1;
    entries.push(createEntry(entry, now, createId));
  }

  return { added, skipped, entries };
}

function parseEntry(
  value: unknown,
): { ok: true; entry: EntryFields | undefined } | { ok: false; issue: EntryFileIssue } {
  if (!isRecord(value)) {
    return { ok: false, issue: "missing-fields" };
  }

  const host = value.host;
  const username = value.username;
  const password = value.password;
  if (typeof host !== "string" || typeof username !== "string" || typeof password !== "string") {
    return { ok: false, issue: "missing-fields" };
  }

  if (isBlankEntry(host, username, password)) {
    return { ok: true, entry: undefined };
  }

  if ("tags" in value && value.tags !== undefined) {
    const tags = readTags(value.tags);
    if (!tags) {
      return { ok: false, issue: "bad-tags" };
    }
    return {
      ok: true,
      entry: { host, username, password, tags },
    };
  }

  return {
    ok: true,
    entry: { host, username, password, tags: [] },
  };
}

function readTags(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const tags: string[] = [];
  for (const tag of value) {
    if (typeof tag !== "string") {
      return undefined;
    }
    tags.push(tag);
  }
  return tags;
}

function isBlankEntry(host: string, username: string, password: string): boolean {
  return host.length === 0 && username.length === 0 && password.length === 0;
}

function entryIdentity(entry: EntryFields): string {
  return JSON.stringify([entry.host, entry.username, entry.password, entry.tags]);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
