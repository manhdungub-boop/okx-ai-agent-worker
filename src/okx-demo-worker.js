import { createOkxDemoWebCryptoSigner } from "./okx-demo-webcrypto-signer.js";
import { createOkxDemoWorkerAccountClient } from "./okx-demo-worker-account-client.js";
import { syncOkxDemoReadOnlySnapshots } from "./okx-demo-snapshot-sync.js";
import { createOkxDemoExecutionRuntime } from "./okx-demo-execution-runtime.js";
import { handleOkxDemoStrategyScanRequest } from "./okx-demo-strategy-scan.js";
import { runOkxDemoExecutionMonitorCron } from "./okx-demo-execution-monitor-cron.js";
export { OkxDemoSnapshotLedger } from "./okx-demo-durable-object-ledger.js";

const MIN_INTERVAL_MS = 60_000;
const LEASE_MS = 30_000;
const OBJECT_NAME = "okx-demo-preview-single-account";

function fail(code) { throw new Error(code); }

/**
 * Bounded Cron entry point for an isolated Preview Worker.
 * Execution HTTP stays 404 unless an isolated Preview operator explicitly enables it.
 * Scheduled snapshot capture remains read-only and cannot submit orders.
 */
export async function runOkxDemoSnapshotCron(env, clock = () => Date.now()) {
  if (!env || env.OKX_DEMO_MODE !== "demo") fail("DEMO_MODE_REQUIRED");
  if (!env.OKX_DEMO_LEDGER || typeof env.OKX_DEMO_LEDGER.idFromName !== "function" ||
      typeof env.OKX_DEMO_LEDGER.get !== "function") fail("DEMO_LEDGER_BINDING_REQUIRED");
  const now = clock();
  if (!Number.isSafeInteger(now) || now <= 0) fail("INVALID_SCHEDULER_CLOCK");

  const id = env.OKX_DEMO_LEDGER.idFromName(OBJECT_NAME);
  const ledger = env.OKX_DEMO_LEDGER.get(id);
  const latest = await ledger.getLatestSnapshotTimes();
  const times = [latest?.equitySnapshotAt ?? null, latest?.cashBalanceSnapshotAt ?? null]
    .filter(value => value !== null);
  if (times.some(value => !Number.isSafeInteger(value) || value <= 0 || value > now)) {
    return Object.freeze({
      status: "ATTENTION_REQUIRED", reason: "SNAPSHOT_CLOCK_SKEW",
      mode: "demo", readOnly: true, orderExecution: false
    });
  }
  const due = times.length !== 2 || times.some(value => now - value >= MIN_INTERVAL_MS);
  if (!due) {
    return Object.freeze({
      status: "NOT_DUE", mode: "demo", readOnly: true, orderExecution: false,
      nextDueAt: Math.min(...times) + MIN_INTERVAL_MS
    });
  }

  const token = globalThis.crypto?.randomUUID?.();
  if (!token) fail("SECURE_RANDOM_UNAVAILABLE");
  const lease = await ledger.claimSnapshotRun({ token, now, leaseMs: LEASE_MS });
  if (!lease?.claimed) {
    return Object.freeze({
      status: "SKIPPED_ALREADY_RUNNING", mode: "demo",
      readOnly: true, orderExecution: false
    });
  }

  try {
    const signer = createOkxDemoWebCryptoSigner({
      mode: "demo", readOnly: true,
      apiKey: env.OKX_DEMO_API_KEY,
      secretKey: env.OKX_DEMO_SECRET_KEY,
      passphrase: env.OKX_DEMO_PASSPHRASE,
      cryptoProvider: globalThis.crypto,
      clock
    });
    const accountClient = createOkxDemoWorkerAccountClient({
      mode: "demo", readOnly: true, signer,
      fetchImpl: globalThis.fetch, timeoutMs: 5000
    });
    const sync = await syncOkxDemoReadOnlySnapshots({
      mode: "demo", accountClient, ledger, clock
    });
    return Object.freeze({
      status: sync.equity.status === "ATTENTION_REQUIRED" ||
        sync.cashBalance.status === "ATTENTION_REQUIRED" ? "PARTIAL_OR_FAILED" : "CAPTURE_ATTEMPTED",
      mode: "demo", readOnly: true, orderExecution: false,
      equity: sync.equity.status, cashBalance: sync.cashBalance.status
    });
  } finally {
    await ledger.releaseSnapshotRun({ token });
  }
}

/**
 * Scheduled reconciliation is read-only and runs only after both isolated
 * Preview execution switches are explicitly enabled. It never submits orders.
 */
export async function runOkxDemoScheduledTasks(env, {
  snapshotCron = runOkxDemoSnapshotCron,
  executionMonitorCron = runOkxDemoExecutionMonitorCron
} = {}) {
  const snapshot = await snapshotCron(env);
  const monitorEnabled = env?.OKX_DEMO_EXECUTION_ENABLED === "true" &&
    env?.OKX_DEMO_ORDER_WRITES_ENABLED === "true";
  const executionMonitor = monitorEnabled
    ? await executionMonitorCron(env)
    : Object.freeze({ status: "DISABLED", mode: "demo", readOnly: true, exchangeOrderWrites: false });
  return Object.freeze({ snapshot, executionMonitor });
}

function previewLandingPage(nonce) {
  return `<!doctype html>
<html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>OKX AI Agent - Preview</title></head>
<body><main><h1>OKX AI Agent - Preview</h1><p>Môi trường kiểm thử riêng. Chưa bật giao dịch.</p>
<p id="auth-status" role="status" aria-live="polite">Đang kiểm tra phiên đăng nhập Google…</p>
<a id="google-login" href="/auth/google/start" hidden>Đăng nhập bằng Google</a>
<section id="reviewer-tools" hidden>
<p>Phiên Google đã được xác thực.</p>
<a href="/api/demo/account/health">Kiểm tra tài khoản OKX Demo (chỉ đọc)</a>
<p><a href="/api/demo/strategy/backtest?instrumentId=BTC-USDT-SWAP">Kiểm tra chiến lược BTC-USDT-SWAP (backtest, không đặt lệnh)</a></p>
<p><a href="/api/demo/risk/diagnostics">Chẩn đoán rủi ro tài khoản (chỉ đọc)</a></p>
</section></main>
<script nonce="${nonce}">
(async () => {
  const status = document.getElementById("auth-status");
  const login = document.getElementById("google-login");
  const tools = document.getElementById("reviewer-tools");
  try {
    const response = await fetch("/auth/session", {
      method: "GET", credentials: "same-origin", cache: "no-store",
      headers: { "accept": "application/json" }
    });
    if (!response.ok) throw new Error("SESSION_CHECK_FAILED");
    const session = await response.json();
    if (session && session.authenticated === true) {
      status.textContent = "Đã đăng nhập Google thành công.";
      tools.hidden = false;
      login.hidden = true;
    } else {
      status.textContent = "Chưa đăng nhập Google.";
      login.hidden = false;
      tools.hidden = true;
    }
  } catch {
    status.textContent = "Chưa xác minh được phiên đăng nhập. Vui lòng tải lại trang.";
    login.hidden = false;
    tools.hidden = true;
  }
})();
</script></body></html>`;
}

export default {
  async fetch(request, env, ctx) {
    const strategyScanResponse=await handleOkxDemoStrategyScanRequest(request);
    if(strategyScanResponse) return strategyScanResponse;
    const url=new URL(request.url);
    if(url.pathname==="/"&&request.method==="GET") {
      const nonce=globalThis.crypto?.randomUUID?.().replaceAll("-","");
      if(!nonce) return new Response("Preview unavailable",{status:503,headers:{"cache-control":"no-store"}});
      return new Response(previewLandingPage(nonce),{status:200,headers:{
        "content-type":"text/html; charset=utf-8","cache-control":"no-store, max-age=0",
        "content-security-policy":`default-src 'none'; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
        "referrer-policy":"no-referrer","x-content-type-options":"nosniff"
      }});
    }
    const oauthRoute=
      request.method==="GET"&&["/auth/session","/auth/google/start","/auth/google/sub-diagnostic/start",
        "/auth/google/sub-diagnostic/connectivity","/auth/google/sub-diagnostic/jwks","/auth/google/callback"].includes(url.pathname)||
      request.method==="POST"&&url.pathname==="/auth/logout";
    const readOnlyReviewerRoute=request.method==="GET"&&["/api/demo/account/health","/api/demo/strategy/backtest","/api/demo/risk/diagnostics"].includes(url.pathname);
    if(env?.OKX_DEMO_EXECUTION_ENABLED!=="true"&&!oauthRoute&&!readOnlyReviewerRoute) {
      return new Response("Not Found",{status:404,headers:{"cache-control":"no-store"}});
    }
    try {
      let accessIdentity=null;
      if(ctx?.access&&typeof ctx.access.getIdentity==="function") {
        try { accessIdentity=await ctx.access.getIdentity(); } catch { accessIdentity=null; }
      }
      const handle = await createOkxDemoExecutionRuntime({ env,accessIdentity });
      return await handle(request);
    } catch {
      // Never expose configuration details, OAuth tokens, signed requests, or exchange payloads.
      return new Response(JSON.stringify({ error: "DEMO_EXECUTION_UNAVAILABLE" }), {
        status: 503,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store, max-age=0",
          "x-content-type-options": "nosniff"
        }
      });
    }
  },
  async scheduled(_event, env, ctx) {
    const task = runOkxDemoScheduledTasks(env).then(result => {
      const snapshotStatus = result.snapshot?.status;
      const monitorStatus = result.executionMonitor?.status;
      if (snapshotStatus === "ATTENTION_REQUIRED" || snapshotStatus === "PARTIAL_OR_FAILED" ||
          monitorStatus === "ATTENTION_REQUIRED") {
        console.error("OKX_DEMO_CRON_ATTENTION_REQUIRED");
      }
      return result;
    }).catch(() => {
      // Log only a fixed marker; never expose credentials, signed requests, or exchange payloads.
      console.error("OKX_DEMO_CRON_FAILED");
    });
    ctx.waitUntil(task);
  }
};
