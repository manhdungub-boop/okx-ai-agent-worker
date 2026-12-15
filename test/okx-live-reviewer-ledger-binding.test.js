import test from "node:test";
import assert from "node:assert/strict";
import {
  getOkxLiveReviewerLedgerStub,
  okxLiveReviewerObjectName
} from "../src/okx-live-reviewer-ledger-binding.js";

test("Live reviewer object names require a Live-only scope", () => {
  assert.equal(
    okxLiveReviewerObjectName("okx-live-reviewer-preview-v1"),
    "okx-live-reviewer-v1:okx-live-reviewer-preview-v1"
  );
  assert.throws(() => okxLiveReviewerObjectName("okx-demo-preview-v1"), /INVALID_LIVE_REVIEWER_SCOPE/);
  assert.throws(() => okxLiveReviewerObjectName("okx-live-reviewer-demo-v1"), /INVALID_LIVE_REVIEWER_SCOPE/);
});

test("Live reviewer ledger fails closed without its dedicated namespace", () => {
  assert.throws(
    () => getOkxLiveReviewerLedgerStub({
      OKX_DEMO_EXECUTION_LEDGER: { idFromName() {}, get() {} },
      OKX_DEMO_EXECUTION_SCOPE_ID: "okx-demo-preview-v1"
    }),
    /LIVE_REVIEWER_LEDGER_BINDING_REQUIRED/
  );
});

test("Live reviewer ledger resolves only through the dedicated binding and scope", () => {
  const calls = [];
  const stub = { kind: "live-reviewer-ledger" };
  const namespace = {
    idFromName(name) { calls.push(["idFromName", name]); return "live-id"; },
    get(id) { calls.push(["get", id]); return stub; }
  };
  const result = getOkxLiveReviewerLedgerStub({
    OKX_LIVE_REVIEWER_LEDGER: namespace,
    OKX_LIVE_REVIEWER_SCOPE_ID: "okx-live-reviewer-preview-v1"
  });
  assert.equal(result, stub);
  assert.deepEqual(calls, [
    ["idFromName", "okx-live-reviewer-v1:okx-live-reviewer-preview-v1"],
    ["get", "live-id"]
  ]);
});

test("Preview reviewer scopes resolve to distinct actor names in the shared namespace", () => {
  const sandboxName = okxLiveReviewerObjectName("okx-live-reviewer-preview-sandbox-v1");
  const prPreviewName = okxLiveReviewerObjectName("okx-live-reviewer-pr145-preview-v1");
  assert.notEqual(sandboxName, prPreviewName);
});
test("Preview resolves its isolated ctx.exports namespace without an env binding", () => {
  const calls = [];
  const stub = { kind: "preview-local-ledger" };
  const previewNamespace = {
    idFromName(name) { calls.push(["idFromName", name]); return "preview-id"; },
    get(id) { calls.push(["get", id]); return stub; }
  };
  const result = getOkxLiveReviewerLedgerStub({
    OKX_LIVE_REVIEWER_SCOPE_ID: "okx-live-reviewer-pr145-preview-v1"
  }, previewNamespace);
  assert.equal(result, stub);
  assert.deepEqual(calls, [
    ["idFromName", "okx-live-reviewer-v1:okx-live-reviewer-pr145-preview-v1"],
    ["get", "preview-id"]
  ]);
});
