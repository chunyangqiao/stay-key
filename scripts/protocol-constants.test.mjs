import assert from "node:assert/strict";
import test from "node:test";

import {
  SYNC_PROTOCOL_VERSION,
  SYNC_SERVICE_HOST,
  SYNC_SERVICE_PATHS,
  SYNC_SERVICE_PORT,
} from "@stay-key/protocol/constants";

test("protocol constants are directly importable by Node scripts", () => {
  assert.equal(SYNC_PROTOCOL_VERSION, 2);
  assert.equal(SYNC_SERVICE_HOST, "127.0.0.1");
  assert.equal(SYNC_SERVICE_PORT, 58321);
  assert.equal(SYNC_SERVICE_PATHS.pairing, "/v1/pairing");
  assert.equal(SYNC_SERVICE_PATHS.events, "/v1/events");
});
