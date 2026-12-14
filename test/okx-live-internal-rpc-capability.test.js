import test from "node:test";
import assert from "node:assert/strict";
import { assertOkxLiveInternalRpcCapability, isValidOkxLiveInternalRpcCapability, matchesOkxLiveInternalRpcCapability } from "../src/okx-live-internal-rpc-capability.js";

const capability = "A".repeat(64);

test("accepts only high-entropy capability-shaped strings", () => {
  assert.equal(isValidOkxLiveInternalRpcCapability(capability), true);
  for (const value of [undefined, null, "", "short", "A".repeat(39), "A".repeat(257), "A".repeat(63)+"="]) {
    assert.equal(isValidOkxLiveInternalRpcCapability(value), false);
  }
});

test("assert helper rejects missing and malformed internal capabilities", () => {
  assert.equal(assertOkxLiveInternalRpcCapability(capability), capability);
  assert.throws(() => assertOkxLiveInternalRpcCapability("short"), /LIVE_INTERNAL_RPC_CAPABILITY_REQUIRED/);
});

test("compares only matching capabilities and fails closed for absent secrets", () => {
  assert.equal(matchesOkxLiveInternalRpcCapability(capability, capability), true);
  assert.equal(matchesOkxLiveInternalRpcCapability(capability, "B".repeat(64)), false);
  assert.equal(matchesOkxLiveInternalRpcCapability(capability, undefined), false);
  assert.equal(matchesOkxLiveInternalRpcCapability("short", capability), false);
});
