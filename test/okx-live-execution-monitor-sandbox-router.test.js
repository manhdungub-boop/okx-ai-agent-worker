import test from "node:test";
import assert from "node:assert/strict";
import { createOkxLiveExecutionMonitorSandboxRouter } from "../src/okx-live-execution-monitor-sandbox-router.js";

test("isolated monitor sandbox exposes no public OAuth or reviewer routes", async () => {
  const route = createOkxLiveExecutionMonitorSandboxRouter();
  for (const path of [
    "/",
    "/auth/google/start",
    "/auth/google/callback",
    "/api/live/account/readonly",
    "/api/live/account/health"
  ]) {
    const response = await route(new Request("https://monitor-preview.example.test" + path));
    assert.equal(response.status, 404, path);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("set-cookie"), null);
    assert.deepEqual(await response.json(), { error: "NOT_FOUND" });
  }
});

test("isolated monitor sandbox rejects all non-read-only public methods", async () => {
  const route = createOkxLiveExecutionMonitorSandboxRouter();
  const response = await route(new Request("https://monitor-preview.example.test/api/live/account/readonly", {
    method: "POST",
    body: JSON.stringify({ action: "anything" }),
    headers: { "content-type": "application/json" }
  }));
  assert.equal(response.status, 404);
  assert.equal(response.headers.get("set-cookie"), null);
});
