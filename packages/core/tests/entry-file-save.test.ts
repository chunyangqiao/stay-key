import { expect, it } from "vitest";

import { saveEntryFile } from "../src";

it.each([
  { isNew: true, expected: undefined },
  { isNew: false, expected: "existing bytes" },
])(
  "rolls back a committed export when the vault locks (new file: $isNew)",
  async ({ isNew, expected }) => {
    const previous = isNew ? "" : "existing bytes";
    let contents: string | undefined = previous;
    let unlocked = true;

    const saved = await saveEntryFile(
      '{"version":1,"entries":[]}\n',
      {
        isNew,
        async open() {
          let pending = "";
          return {
            async write(text) {
              pending = text;
            },
            async close() {
              contents = pending;
              unlocked = false;
            },
            async abort() {
              throw new Error("cannot abort a closed writer");
            },
          };
        },
        async restore() {
          contents = previous;
        },
        async remove() {
          contents = undefined;
        },
      },
      () => unlocked,
    );

    expect(saved).toBe(false);
    expect(contents).toBe(expected);
  },
);

it("removes a new export when the write fails after the vault locks", async () => {
  let contents: string | undefined = "";
  let unlocked = true;

  const saving = saveEntryFile(
    '{"version":1,"entries":[]}\n',
    {
      isNew: true,
      async open() {
        return {
          async write() {
            unlocked = false;
            throw new Error("disk full");
          },
          async close() {
            throw new Error("cannot close a failed writer");
          },
          async abort() {},
        };
      },
      async restore() {
        contents = "";
      },
      async remove() {
        contents = undefined;
      },
    },
    () => unlocked,
  );

  await expect(saving).rejects.toThrow("disk full");
  expect(contents).toBeUndefined();
});

it("removes a new export when the write fails while the session remains current", async () => {
  let contents: string | undefined = "";

  const saving = saveEntryFile(
    '{"version":1,"entries":[]}\n',
    {
      isNew: true,
      async open() {
        return {
          async write() {
            throw new Error("disk full");
          },
          async close() {
            throw new Error("cannot close a failed writer");
          },
          async abort() {},
        };
      },
      async restore() {
        contents = "";
      },
      async remove() {
        contents = undefined;
      },
    },
    () => true,
  );

  await expect(saving).rejects.toThrow("disk full");
  expect(contents).toBeUndefined();
});
