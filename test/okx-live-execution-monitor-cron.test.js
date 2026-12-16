import test from "node:test";
import assert from "node:assert/strict";
import { runOkxLiveExecutionMonitorCron } from "../src/okx-live-execution-monitor-cron.js";
import { createOkxLiveExecutionMonitorCronAuthHandler } from "../src/okx-live-execution-monitor-cron-auth.js";
import { runOkxLiveExecutionMonitor } from "../src/okx-live-execution-monitor.js";
import { runOkxLiveExecutionMonitorScheduler } from "../src/okx-live-execution-monitor-scheduler.js";

const policy = {
  status: "APPROVED_FOR_PREVIEW_VALIDATION", enabled: false, approved: true,
  approvalRequired: false, notForExecution: true,
  scope: "okx-live-execution-preview-v1", accountingCurrency: "USDT",
  calendar: { timezone: "Asia/Ho_Chi_Minh" },
  approval: { approvedBy: "operator_chat_confirmation", approvedAt: "2026-12-10T16:45:00Z" },
  policy: {
    capitalUsdt: 100, maxLossPerTradeUsdt: 0.25, dailyLossLimitUsdt: 1,
    weeklyLossLimitUsdt: 2.5, maxDrawdownUsdt: 2.5, maxConcurrentPositions: 1,
    maxPositionNotionalUsdt: 25, maxAggregateExposureUsdt: 25,
    allowedInstruments: ["BTC-USDT-SWAP", "ETH-USDT-SWAP"],
    allowedMarginModes: ["isolated"], maxLeverage: 2, minRewardRisk: 1.5,
    maxMarketDataAgeMs: 30000, minLiquidationBufferPct: 0.02,
    roundTripFeeReserveRate: 0.001, fundingReserveRate: 0.001,
    allowedSides: ["long", "short"], allowedOrderTypes: ["limit"]
  }
};
const env = {
  OKX_LIVE_EXECUTION_MONITOR_CRON_ENABLED: "true",
  OKX_LIVE_EXECUTION_SCOPE_ID: "okx-live-execution-preview-v1",
  OKX_LIVE_EXECUTION_MONITOR_CRON_TOKEN: "T".repeat(48),
  OKX_LIVE_RISK_POLICY_JSON: JSON.stringify(policy),
  OKX_LIVE_READONLY_API_KEY: "test-readonly-key",
  OKX_LIVE_READONLY_SECRET_KEY: "test-readonly-secret",
  OKX_LIVE_READONLY_PASSPHRASE: "test-readonly-passphrase",
  // General trade-capable credentials must never be used as a fallback.
  OKX_LIVE_API_KEY: "must-not-be-used",
  OKX_LIVE_SECRET_KEY: "must-not-be-used",
  OKX_LIVE_PASSPHRASE: "must-not-be-used"
};
const clock = () => 1797200000000;

test("disabled cron exits without constructing clients", async () => {
  let constructed = false;
  const result = await runOkxLiveExecutionMonitorCron({ ...env, OKX_LIVE_EXECUTION_MONITOR_CRON_ENABLED: "false" }, clock, null, {
    signerFactory: () => { constructed = true; }
  });
  assert.equal(result.status, "DISABLED");
  assert.equal(constructed, false);
  assert.equal(result.exchangeOrderWrites, false);
});

test("cron uses dedicated read-only credentials and processes bounded monitor", async () => {
  const calls = [];
  const ledger = { marker: "isolated-live-ledger" };
  const result = await runOkxLiveExecutionMonitorCron(env, clock, ledger, {
    signerFactory: options => {
      calls.push(["signer", options.mode, options.readOnly, options.apiKey, options.secretKey, options.passphrase]);
      return { mode: "live", readOnly: true, signGet: async () => ({}) };
    },
    clientFactory: options => {
      calls.push(["account-client", options.mode, options.readOnly]);
      return { mode: "live", readOnly: true };
    },
    publicClientFactory: () => ({ marker: "public-read-only" }),
    runtimeFactory: options => {
      calls.push(["runtime", options.writeEnabled, options.reviewerLedgerStub === ledger, options.internalRpcSecret === env.OKX_LIVE_EXECUTION_MONITOR_CRON_TOKEN]);
      return {
        mode: "live", writeEnabled: false,
        ledger: {
          getStrategyImportStreams: async () => [
            { streamKey: "okx_live_fills:BTC-USDT-SWAP", complete: true },
            { streamKey: "okx_live_fills:ETH-USDT-SWAP", complete: true },
            { streamKey: "okx_live_funding:BTC-USDT-SWAP", complete: true },
            { streamKey: "okx_live_funding:ETH-USDT-SWAP", complete: true }
          ],
          listReconciliationCandidates: async input => {
            assert.equal(input.limit, 5);
            return [{ intentId: "intent-1" }];
          },
          recordReconciliation: async input => {
            calls.push(["record", input]);
            return { status: "RECONCILED", intentId: input.intentId };
          }
        },
        syncEquitySnapshot: async () => { calls.push(["equity-sync"]); return { appended: true }; },
        syncPnlHistory: async () => { calls.push(["initial-pnl-sync"]); return { mode: "live", readOnly: true, orderExecution: false, complete: true }; },
        syncPnlHistoryIncremental: async () => { calls.push(["incremental-pnl-sync"]); return { mode: "live", readOnly: true, orderExecution: false, complete: true }; },
        reconciler: { mode: "live", readOnly: true, reconcileIntent: async id => ({ status: "RECONCILED", intentId: id }) }
      };
    }
  });
  assert.deepEqual(calls, [
    ["signer", "live", true, "test-readonly-key", "test-readonly-secret", "test-readonly-passphrase"],
    ["account-client", "live", true],
    ["runtime", false, true, true],
    ["equity-sync"],
    ["incremental-pnl-sync"],
    ["record", { intentId: "intent-1" }]
  ]);
  assert.equal(result.status, "RECONCILED");
  assert.equal(result.checked, 1);
  assert.equal(result.exchangeOrderWrites, false);
});

test("fresh isolated ledger completes initial history and incremental refresh before reconciliation", async () => {
  const calls = [];
  const result = await runOkxLiveExecutionMonitorCron(env, clock, {}, {
    signerFactory: () => ({ mode: "live", readOnly: true, signGet: async () => ({}) }),
    clientFactory: () => ({ mode: "live", readOnly: true }),
    publicClientFactory: () => ({}),
    runtimeFactory: () => ({
      mode: "live", writeEnabled: false,
      ledger: {
        getStrategyImportStreams: async () => [],
        listReconciliationCandidates: async () => [{ intentId: "intent-fresh-ledger" }],
        recordReconciliation: async input => { calls.push(["record", input]); return { status: "RECONCILED" }; }
      },
      syncEquitySnapshot: async () => { calls.push(["equity-sync"]); return { appended: true }; },
      syncPnlHistory: async () => {
        calls.push(["initial-pnl-sync"]);
        return { mode: "live", readOnly: true, orderExecution: false, complete: true };
      },
      syncPnlHistoryIncremental: async () => {
        calls.push(["incremental-pnl-sync"]);
        return { mode: "live", readOnly: true, orderExecution: false, complete: true };
      },
      reconciler: { mode: "live", readOnly: true }
    })
  });
  assert.deepEqual(calls, [
    ["equity-sync"], ["initial-pnl-sync"], ["incremental-pnl-sync"],
    ["record", { intentId: "intent-fresh-ledger" }]
  ]);
  assert.equal(result.status, "RECONCILED");
  assert.equal(result.checked, 1);
  assert.equal(result.exchangeOrderWrites, false);
});

test("cron refuses reconciliation until the isolated ledger has a complete PnL history baseline", async () => {
  let monitorCalled = false;
  const result = await runOkxLiveExecutionMonitorCron(env, clock, {}, {
    signerFactory: () => ({ mode: "live", readOnly: true, signGet: async () => ({}) }),
    clientFactory: () => ({ mode: "live", readOnly: true }),
    publicClientFactory: () => ({}),
    runtimeFactory: () => ({
      mode: "live", writeEnabled: false,
      ledger: { getStrategyImportStreams: async () => [], listReconciliationCandidates: async () => [{ intentId: "intent-incomplete-history" }], recordReconciliation: async () => { monitorCalled = true; return { status: "RECONCILED" }; } },
      syncEquitySnapshot: async () => ({ appended: true }),
      syncPnlHistory: async () => ({ mode: "live", readOnly: true, orderExecution: false, complete: false }),
      syncPnlHistoryIncremental: async () => { throw new Error("INCREMENTAL_IMPORT_MUST_NOT_RUN"); },
      reconciler: { mode: "live", readOnly: true }
    })
  });
  assert.equal(result.status, "ATTENTION_REQUIRED");
  assert.equal(result.checked, 0);
  assert.equal(result.exchangeOrderWrites, false);
  assert.equal(monitorCalled, false);
});

test("cron fails closed when dedicated read-only credentials are missing", async () => {
  await assert.rejects(
    runOkxLiveExecutionMonitorCron({
      ...env,
      OKX_LIVE_READONLY_API_KEY: "",
      OKX_LIVE_READONLY_SECRET_KEY: "",
      OKX_LIVE_READONLY_PASSPHRASE: ""
    }, clock, {}),
    /LIVE_READ_ONLY_CREDENTIALS_MISSING/
  );
});

test("cron fails closed for wrong scope and invalid preview policy", async () => {
  await assert.rejects(
    runOkxLiveExecutionMonitorCron({ ...env, OKX_LIVE_EXECUTION_SCOPE_ID: "okx-live-execution-live-v1" }, clock, {}),
    /LIVE_EXECUTION_SCOPE_REQUIRED/
  );
  await assert.rejects(
    runOkxLiveExecutionMonitorCron({ ...env, OKX_LIVE_RISK_POLICY_JSON: "{}" }, clock, {}),
    /LIVE_PREVIEW_RISK_POLICY_INVALID/
  );
});

test("cron rejects write-enabled signer/runtime", async () => {
  await assert.rejects(runOkxLiveExecutionMonitorCron(env, clock, {}, {
    signerFactory: () => ({ mode: "live", readOnly: false, signGet: async () => ({}) })
  }), /LIVE_READ_ONLY_SIGNER_REQUIRED/);
  await assert.rejects(runOkxLiveExecutionMonitorCron(env, clock, {}, {
    signerFactory: () => ({ mode: "live", readOnly: true, signGet: async () => ({}) }),
    clientFactory: () => ({ mode: "live", readOnly: true }),
    publicClientFactory: () => ({}),
    runtimeFactory: () => ({ mode: "live", writeEnabled: true, reconciler: { mode: "live", readOnly: true } })
  }), /LIVE_READ_ONLY_RUNTIME_REQUIRED/);
});

test("cron auth rejects missing token and reports only sanitized result", async () => {
  let ran = false;
  let receivedContext = null;
  const handler = createOkxLiveExecutionMonitorCronAuthHandler({
    runCron: async (_env, context) => {
      ran = true;
      receivedContext = context;
      return { status: "NOT_DUE", mode: "live", readOnly: true, exchangeOrderWrites: false, checked: 0 };
    }
  });
  const secret = "x".repeat(48);
  const request = new Request("https://preview.example/api/internal/live/execution/reconcile/cron", {
    method: "POST", headers: { authorization: "Bearer " + secret }
  });
  const denied = await handler(request, { ...env, OKX_LIVE_EXECUTION_MONITOR_CRON_TOKEN: "different".repeat(5) });
  assert.equal(denied.status, 404);
  assert.equal(ran, false);
  const context = { exports: { OkxLiveReviewerLedger: { marker: "preview-local-namespace" } } };
  const accepted = await handler(request, { ...env, OKX_LIVE_EXECUTION_MONITOR_CRON_TOKEN: secret }, context);
  assert.equal(accepted.status, 200);
  assert.equal(ran, true);
  assert.equal(receivedContext, context);
  const body = await accepted.json();
  assert.deepEqual(body, {
    status: "NOT_DUE", mode: "live", readOnly: true,
    exchangeOrderWrites: false, checked: 0, attentionRequired: false
  });
});

test("cron auth fails closed when runner throws", async () => {
  const handler = createOkxLiveExecutionMonitorCronAuthHandler({ runCron: async () => { throw new Error("SECRET_VALUE_MUST_NOT_ESCAPE"); } });
  const secret = "z".repeat(48);
  const response = await handler(new Request("https://preview.example/internal", {
    method: "POST", headers: { authorization: "Bearer " + secret }
  }), { ...env, OKX_LIVE_EXECUTION_MONITOR_CRON_TOKEN: secret });
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.error, "LIVE_EXECUTION_MONITOR_CRON_FAILED");
  assert.equal(JSON.stringify(body).includes("SECRET_VALUE"), false);
});

test("deferred equal-timestamp fill refresh propagates through monitor, Cron auth, and scheduler as unhealthy", async () => {
  const secret = "q".repeat(48);
  const runtime = {
    mode: "live", writeEnabled: false,
    ledger: {
      listReconciliationCandidates: async () => [{ intentId: "intent-equal-uTime" }],
      recordReconciliation: async ({ intentId }) => ({
        status: "FILL_HISTORY_PENDING", intentId,
        reason: "ORDER_FILL_HISTORY_REFRESHED"
      }),
      freezeScope: async () => ({ frozen: true })
    }
  };
  const handler = createOkxLiveExecutionMonitorCronAuthHandler({
    runCron: async () => runOkxLiveExecutionMonitor({
      mode: "live", runtime, clock, beforeReconciliation: async () => true
    })
  });
  const schedulerEnv = {
    PREVIEW_URL: "https://085f5871-okx-ai-agent-live-monitor-sandbox.okx-ai-agent-preview.workers.dev/api/internal/live/execution/reconcile/cron",
    CRON_TOKEN: secret
  };
  await assert.rejects(
    runOkxLiveExecutionMonitorScheduler(schedulerEnv, async (url, init) => {
      const response = await handler(new Request(url, init), {
        OKX_LIVE_EXECUTION_MONITOR_CRON_TOKEN: secret,
        OKX_LIVE_EXECUTION_MONITOR_CRON_ENABLED: "true",
        OKX_LIVE_EXECUTION_SCOPE_ID: "okx-live-execution-preview-v1"
      });
      assert.equal(response.status, 503);
      const body = await response.json();
      assert.deepEqual(body, {
        status: "ATTENTION_REQUIRED", mode: "live", readOnly: true,
        exchangeOrderWrites: false, checked: 1, attentionRequired: true
      });
      return new Response(JSON.stringify(body), {
        status: response.status, headers: { "content-type": "application/json" }
      });
    }),
    /LIVE_EXECUTION_MONITOR_SCHEDULER_UNHEALTHY/
  );
});

test("cron auth surfaces attention-required reconciliation as non-success", async () => {
  const handler = createOkxLiveExecutionMonitorCronAuthHandler({
    runCron: async () => ({ status: "ATTENTION_REQUIRED", mode: "live", readOnly: true, exchangeOrderWrites: false, checked: 1 })
  });
  const secret = "a".repeat(48);
  const response = await handler(new Request("https://preview.example/internal", {
    method: "POST", headers: { authorization: "Bearer " + secret }
  }), { ...env, OKX_LIVE_EXECUTION_MONITOR_CRON_TOKEN: secret });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {
    status: "ATTENTION_REQUIRED", mode: "live", readOnly: true,
    exchangeOrderWrites: false, checked: 1, attentionRequired: true
  });
});
