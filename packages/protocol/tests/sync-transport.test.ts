import { describe, expect, it } from "vitest";

import { SYNC_PROTOCOL_VERSION, parseSyncEvent } from "../src";

describe("sync event stream payloads", () => {
  it("parses the ready, envelope-updated, and vault-reset events the service broadcasts", () => {
    expect(
      parseSyncEvent({
        protocolVersion: SYNC_PROTOCOL_VERSION,
        type: "ready",
        syncRevision: 0,
        authRevision: 0,
      }),
    ).toEqual({
      protocolVersion: SYNC_PROTOCOL_VERSION,
      type: "ready",
      syncRevision: 0,
      authRevision: 0,
    });
    expect(
      parseSyncEvent({
        protocolVersion: SYNC_PROTOCOL_VERSION,
        type: "envelope-updated",
        syncRevision: 2,
        authRevision: 1,
      }),
    ).toEqual({
      protocolVersion: SYNC_PROTOCOL_VERSION,
      type: "envelope-updated",
      syncRevision: 2,
      authRevision: 1,
    });
    expect(
      parseSyncEvent({
        protocolVersion: SYNC_PROTOCOL_VERSION,
        type: "vault-reset",
        syncRevision: 3,
        authRevision: 2,
      }),
    ).toEqual({
      protocolVersion: SYNC_PROTOCOL_VERSION,
      type: "vault-reset",
      syncRevision: 3,
      authRevision: 2,
    });
  });

  it("rejects unknown event types, unknown fields, and invalid revisions", () => {
    expect(
      parseSyncEvent({
        protocolVersion: SYNC_PROTOCOL_VERSION,
        type: "vault-deleted",
        syncRevision: 0,
        authRevision: 0,
      }),
    ).toBeUndefined();
    expect(
      parseSyncEvent({
        protocolVersion: SYNC_PROTOCOL_VERSION,
        type: "ready",
        syncRevision: 0,
        authRevision: 0,
        extra: true,
      }),
    ).toBeUndefined();
    expect(
      parseSyncEvent({
        protocolVersion: SYNC_PROTOCOL_VERSION,
        type: "ready",
        syncRevision: -1,
        authRevision: 0,
      }),
    ).toBeUndefined();
    expect(
      parseSyncEvent({ protocolVersion: SYNC_PROTOCOL_VERSION, type: "ready", syncRevision: 0 }),
    ).toBeUndefined();
    expect(
      parseSyncEvent({
        protocolVersion: SYNC_PROTOCOL_VERSION + 1,
        type: "ready",
        syncRevision: 0,
        authRevision: 0,
      }),
    ).toBeUndefined();
    expect(parseSyncEvent("ready")).toBeUndefined();
  });
});
