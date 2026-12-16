export { OkxLiveReviewerLedger } from "./okx-live-execution-monitor-sandbox.js";
import { runOkxLiveExecutionMonitorCron } from "./okx-live-execution-monitor-cron.js";
import { createOkxLiveExecutionMonitorCronAuthHandler } from "./okx-live-execution-monitor-cron-auth.js";
import { getOkxLiveReviewerLedgerStub } from "./okx-live-reviewer-ledger-binding.js";
import { createOkxLiveExecutionMonitorSandboxRouter } from "./okx-live-execution-monitor-sandbox-router.js";

// This Preview binds to the existing shared Preview Worker's Durable Object.
// It deliberately exports no local Durable Object namespace of its own.
const routePublicRequest = createOkxLiveExecutionMonitorSandboxRouter();
const handleMonitor = createOkxLiveExecutionMonitorCronAuthHandler({
  runCron: env => runOkxLiveExecutionMonitorCron(
    env,
    undefined,
    getOkxLiveReviewerLedgerStub(env)
  )
});

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/internal/live/execution/reconcile/cron") {
      return handleMonitor(request, env);
    }
    return routePublicRequest(request);
  }
};
