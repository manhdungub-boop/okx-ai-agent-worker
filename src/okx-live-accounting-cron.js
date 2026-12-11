import { createOkxLiveExecutionAccountingHandler } from "./okx-live-execution-accounting-handler.js";
import { getOkxLiveReviewerLedgerStub } from "./okx-live-reviewer-ledger-binding.js";

const INTERNAL_ORIGIN = "https://live-accounting-cron.internal.invalid";
const INTERNAL_CSRF = "LIVE_ACCOUNTING_CRON_INTERNAL_ONLY";
function fail(code) { throw new Error(code); }

/**
 * Internal scheduled refresh only. No public route invokes this function.
 * It reuses the accounting handler's Live read-only signer/importer; writes
 * are limited to idempotent accounting rows in the isolated Live ledger.
 * Cloudflare Worker Previews do not receive Cron events, so this function
 * is inert unless enabled in a separately deployed non-production Worker.
 */
export async function runOkxLiveAccountingCron(env, clock = () => Date.now(), ledgerOverride = null) {
  if (env?.OKX_LIVE_ACCOUNTING_CRON_ENABLED !== "true") {
    return Object.freeze({ status: "DISABLED", mode: "live", readOnly: true, exchangeOrderWrites: false });
  }
  if (env?.OKX_LIVE_EXECUTION_SCOPE_ID !== "okx-live-execution-preview-v1") fail("LIVE_EXECUTION_SCOPE_REQUIRED");
  if (!ledgerOverride && !env?.OKX_LIVE_REVIEWER_LEDGER) fail("LIVE_REVIEWER_LEDGER_REQUIRED");
  const now = clock();
  if (!Number.isSafeInteger(now) || now <= 0) fail("INVALID_LIVE_ACCOUNTING_CRON_CLOCK");
  const ledger = ledgerOverride ?? getOkxLiveReviewerLedgerStub(env);
  const handler = createOkxLiveExecutionAccountingHandler({
    env, authenticateRequest: async () => ({ roles: ["reviewer"], csrfToken: INTERNAL_CSRF }),
    ledgerStubFactory: () => ledger, fetchImpl: globalThis.fetch,
    cryptoProvider: globalThis.crypto, clock, maxPagesPerStream: 2
  });
  const request = new Request(`${INTERNAL_ORIGIN}/api/live/execution/accounting/sync`, {
    method: "POST", headers: { origin: INTERNAL_ORIGIN, "content-type": "application/json", "x-csrf-token": INTERNAL_CSRF }, body: "{}"
  });
  const response = await handler(request);
  let result; try { result = await response.json(); } catch { fail("LIVE_ACCOUNTING_CRON_RESPONSE_INVALID"); }
  if (response.status !== 200 && response.status !== 202) {
    return Object.freeze({ status: "FAILED", mode: "live", readOnly: true, exchangeOrderWrites: false, httpStatus: response.status, error: result?.error ?? "LIVE_ACCOUNTING_CRON_FAILED", diagnosticCode: result?.diagnosticCode ?? null });
  }
  return Object.freeze({ status: response.status === 200 ? "OK" : "INCOMPLETE", mode: "live", readOnly: true, exchangeOrderWrites: false, completedPnlStreams: result.completedPnlStreams, pnlImportStreams: result.pnlImportStreams, equitySnapshotRecorded: result.equitySnapshotRecorded === true, equitySnapshotDuplicate: result.equitySnapshotDuplicate === true, latestEquitySnapshotAt: result.latestEquitySnapshotAt });
}
