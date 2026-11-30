import { describe, expect, it } from "vitest";

import { parseSyncEvent } from "../src";

describe("sync event stream payloads", () => {
  it("parses the ready and envelope-updated events the service broadcasts", () => {
    expect(parseSyncEvent({ type: "ready", syncRevision: 0, authRevision: 0 })).toEqual({
      type: "ready",
      syncRevision: 0,
      authRevision: 0,
    });
    expect(parseSyncEvent({ type: "envelope-updated", syncRevision: 2, authRevision: 1 })).toEqual({
      type: "envelope-updated",
      syncRevision: 2,
      authRevision: 1,
    });
  });

  it("rejects unknown event types, unknown fields, and invalid revisions", () => {
    expect(
      parseSyncEvent({ type: "vault-reset", syncRevision: 0, authRevision: 0 }),
    ).toBeUndefined();
    expect(
      parseSyncEvent({ type: "ready", syncRevision: 0, authRevision: 0, extra: true }),
    ).toBeUndefined();
    expect(parseSyncEvent({ type: "ready", syncRevision: -1, authRevision: 0 })).toBeUndefined();
    expect(parseSyncEvent({ type: "ready", syncRevision: 0 })).toBeUndefined();
    expect(parseSyncEvent("ready")).toBeUndefined();
  });
});
