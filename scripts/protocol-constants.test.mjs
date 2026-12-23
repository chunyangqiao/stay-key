import assert from "node:assert/strict";
import test from "node:test";

import {
  SYNC_COUNTER_OPERATION_HEADER,
  SYNC_PROTOCOL_VERSION,
  SYNC_RESET_AUTH_REVISION_HEADER,
  SYNC_RESET_REVISION_HEADER,
  SYNC_SERVICE_HOST,
  SYNC_SERVICE_PATHS,
  SYNC_SERVICE_PORT,
} from "@stay-key/protocol/constants";

test("protocol constants are directly importable by Node scripts", () => {
  assert.equal(SYNC_PROTOCOL_VERSION, 3);
  assert.equal(SYNC_COUNTER_OPERATION_HEADER, "x-stay-key-counter-operation");
  assert.equal(SYNC_RESET_REVISION_HEADER, "x-stay-key-reset-revision");
  assert.equal(SYNC_RESET_AUTH_REVISION_HEADER, "x-stay-key-reset-auth-revision");
  assert.equal(SYNC_SERVICE_HOST, "127.0.0.1");
  assert.equal(SYNC_SERVICE_PORT, 58321);
  assert.equal(SYNC_SERVICE_PATHS.pairing, "/v1/pairing");
  assert.equal(SYNC_SERVICE_PATHS.events, "/v1/events");
  assert.equal(SYNC_SERVICE_PATHS.envelope, "/v1/envelope");
  assert.equal(SYNC_SERVICE_PATHS.migration, "/v1/migration");
  assert.equal(SYNC_SERVICE_PATHS.health, "/v1/health");
});
