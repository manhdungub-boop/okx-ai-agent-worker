import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { loadOkxLivePreviewRiskPolicy } from "../src/okx-live-preview-risk-policy.js";

const approved = JSON.parse(await readFile(new URL("../docs/okx-live-risk-policy-proposal.json", import.meta.url), "utf8"));

test("Preview risk policy loader rejects sparse entries in every allowlist", () => {
  for (const field of ["allowedInstruments", "allowedMarginModes", "allowedSides", "allowedOrderTypes"]) {
    const doc = structuredClone(approved);
    doc.policy[field] = new Array(doc.policy[field].length);
    const result = loadOkxLivePreviewRiskPolicy(doc);
    assert.equal(result.valid, false, `${field} must reject sparse entries`);
    assert.equal(result.code, "RISK_POLICY_LIMITS_INVALID", `${field} must preserve the existing error code`);
  }
});
