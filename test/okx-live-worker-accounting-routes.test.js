import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here=dirname(fileURLToPath(import.meta.url));
const worker=readFileSync(resolve(here,"../src/okx-demo-worker-cloudflare.js"),"utf8");

test("Worker exposes reviewer accounting status/sync only and leaves Live submit/order routes disabled",()=>{
 assert.match(worker,/\/api\/live\/execution\/accounting\/status/);
 assert.match(worker,/\/api\/live\/execution\/preview\/status/);
 assert.match(worker,/createOkxLiveExecutionPreviewStatusHandler/);
 assert.match(worker,/\/api\/live\/execution\/accounting\/sync/);
 assert.match(worker,/\/api\/live\/execution\/kill-switch\/activate/);
 assert.match(worker,/LIVE_ROUTE_NOT_ENABLED/);
 assert.doesNotMatch(worker,/\/api\/live\/execution\/submit/);
 assert.doesNotMatch(worker,/\/api\/live\/order(?:s)?(?:["/])/);
});
