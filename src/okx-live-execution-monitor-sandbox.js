import { DurableObject } from "cloudflare:workers";
import { createOkxLiveReviewerLedgerRpcClass } from "./okx-live-reviewer-durable-object.js";
import { runOkxLiveExecutionMonitorCron } from "./okx-live-execution-monitor-cron.js";
import { createOkxLiveExecutionMonitorCronAuthHandler } from "./okx-live-execution-monitor-cron-auth.js";

// This isolated sandbox exports exactly one Durable Object class.
export const OkxLiveReviewerLedger = createOkxLiveReviewerLedgerRpcClass(DurableObject);

const handleMonitor = createOkxLiveExecutionMonitorCronAuthHandler({
  runCron: env => runOkxLiveExecutionMonitorCron(env)
});

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== "/api/internal/live/execution/reconcile/cron") {
      return new Response(JSON.stringify({ error: "NOT_FOUND" }), {
        status: 404,
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
      });
    }
    return handleMonitor(request, env);
  }
};
