import test from "node:test";
import assert from "node:assert/strict";
import { createOkxLiveAccountingAuthProbeHandler } from "../src/okx-live-accounting-auth-probe.js";

const token = "p".repeat(48);
const env = {
  OKX_LIVE_ACCOUNTING_CRON_TOKEN: token,
  OKX_LIVE_ACCOUNTING_CRON_ENABLED: "true",
  OKX_LIVE_EXECUTION_SCOPE_ID: "okx-live-execution-preview-v1"
};
const request = (authorization = "Bearer " + token, method = "POST") =>
  new Request("https://preview.internal.invalid/api/internal/live/accounting/auth-probe", {
    method,
    headers: { authorization }
  });

test("auth probe accepts the matching Preview scheduler token without a response body", async () => {
  const handler = createOkxLiveAccountingAuthProbeHandler();
  const response = await handler(request(), env);
  assert.equal(response.status, 204);
  assert.equal(await response.text(), "");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
});

test("auth probe rejects missing, malformed, and incorrect credentials", async () => {
  const handler = createOkxLiveAccountingAuthProbeHandler();
  for (const authorization of ["", "Basic " + token, "Bearer wrong"]) {
    assert.equal((await handler(request(authorization), env)).status, 404);
  }
  assert.equal((await handler(request(), {
    ...env,
    OKX_LIVE_ACCOUNTING_CRON_TOKEN: "short"
  })).status, 404);
});

test("auth probe enforces POST and exact Preview scope without side effects", async () => {
  const handler = createOkxLiveAccountingAuthProbeHandler();
  assert.equal((await handler(request("Bearer " + token, "GET"), env)).status, 405);
  assert.equal((await handler(request(), {
    ...env,
    OKX_LIVE_ACCOUNTING_CRON_ENABLED: "false"
  })).status, 503);
  assert.equal((await handler(request(), {
    ...env,
    OKX_LIVE_EXECUTION_SCOPE_ID: "production"
  })).status, 503);
});
