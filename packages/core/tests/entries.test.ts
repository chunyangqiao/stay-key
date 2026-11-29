import { expect, it } from "vitest";

import { addEntry, deleteEntry, parseEntryDraft, updateEntry } from "../src";

it("adds, edits, and deletes an entry by ID without changing another entry for the same host", () => {
  const fields = parseEntryDraft({
    host: " https://EXAMPLE.test/a ",
    username: " amy ",
    password: " secret ",
    tags: "work，shared work",
  });
  if (!fields) {
    throw new Error("expected a valid draft");
  }
  const createdAt = "2026-11-02T00:00:00.000Z";
  const updatedAt = "2026-11-03T00:00:00.000Z";
  const first = addEntry([], fields, createdAt, () => "first");
  expect(first).toEqual([
    {
      id: "first",
      host: "https://EXAMPLE.test/a",
      username: "amy",
      password: " secret ",
      tags: ["work", "shared", "work"],
      updatedAt: createdAt,
    },
  ]);

  const both = addEntry(first, fields, createdAt, () => "second");
  const edited = updateEntry(both, "first", { ...fields, tags: [], username: "new" }, updatedAt);
  expect(edited).toEqual([
    { ...first[0], username: "new", tags: [], updatedAt },
    { ...first[0], id: "second" },
  ]);
  expect(deleteEntry(edited, "first")).toEqual([{ ...first[0], id: "second" }]);
  expect(both).toEqual([first[0], { ...first[0], id: "second" }]);
});
