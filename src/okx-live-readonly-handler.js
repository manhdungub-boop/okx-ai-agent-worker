import { createOkxLiveReadOnlySigner } from "./okx-live-readonly-signer.js";
import { createOkxLiveReadOnlyClient } from "./okx-live-readonly-client.js";

const responseHeaders = Object.freeze({
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store, max-age=0",
  pragma: "no-cache",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  vary: "cookie"
});
const text = value => typeof value === "string" && value.trim().length > 0;
function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: responseHeaders });
}
function safeCode(error) {
  const code = error && typeof error.message === "string" ? error.message : "";
  if (/^[A-Z0-9_]{1,64}$/.test(code)) return code;
  if (error?.name === "TypeError") return "NETWORK_OR_FETCH_ERROR";
  if (error?.name === "AbortError") return "REQUEST_ABORTED";
  return "UNEXPECTED_ERROR";
}
async function readStep(name, promise) {
  try { return await promise; }
  catch (error) {
    const wrapped = new Error("LIVE_READ_" + name + "_" + safeCode(error));
    wrapped.name = "LiveReadDiagnostic";
    throw wrapped;
  }
}

/** Reviewer-authenticated Live account snapshot only; no order/cancel/transfer/withdraw capability. */
export function createOkxLiveReadOnlyAccountHandler({
  env, authenticateRequest, fetchImpl = globalThis.fetch,
  cryptoProvider = globalThis.crypto, clock = () => Date.now(),
  signerFactory = createOkxLiveReadOnlySigner,
  clientFactory = createOkxLiveReadOnlyClient
} = {}) {
  if (typeof authenticateRequest !== "function" || typeof signerFactory !== "function" ||
      typeof clientFactory !== "function" || typeof clock !== "function") {
    throw new Error("LIVE_READ_ONLY_HANDLER_CONFIGURATION_INVALID");
  }
  return async function handleLiveAccountHealth(request) {
    if (request?.method !== "GET") return json(405, { error: "METHOD_NOT_ALLOWED" });
    let reviewer = null;
    try { reviewer = await authenticateRequest(request); } catch { reviewer = null; }
    if (!reviewer || !Array.isArray(reviewer.roles) || !reviewer.roles.includes("reviewer")) {
      return json(401, { error: "REVIEWER_AUTHENTICATION_REQUIRED" });
    }
    const keys = ["OKX_LIVE_API_KEY", "OKX_LIVE_SECRET_KEY", "OKX_LIVE_PASSPHRASE"];
    if (!env || keys.some(key => !text(env[key]))) {
      return json(503, { error: "LIVE_ACCOUNT_READ_UNAVAILABLE", diagnosticCode: "LIVE_CREDENTIALS_MISSING" });
    }
    const now = clock();
    if (!Number.isSafeInteger(now) || now <= 0) {
      return json(503, { error: "LIVE_ACCOUNT_READ_UNAVAILABLE", diagnosticCode: "CLOCK_INVALID" });
    }
    try {
      const signer = signerFactory({
        mode: "live", readOnly: true,
        apiKey: env.OKX_LIVE_API_KEY,
        secretKey: env.OKX_LIVE_SECRET_KEY,
        passphrase: env.OKX_LIVE_PASSPHRASE,
        cryptoProvider, clock
      });
      const client = clientFactory({ mode: "live", readOnly: true, signer, fetchImpl, timeoutMs: 5000 });
      // Read every fixed GET endpoint and retain only sanitized per-endpoint
      // diagnostics. Promise.all previously exposed only the first rejection,
      // hiding whether other independently signed reads succeeded.
      const reads = [
        ["ACCOUNT_CONFIG", () => client.getAccountConfig()],
        ["BALANCE", () => client.getBalance()],
        ["POSITIONS", () => client.getPositions()],
        ["POSITION_RISK", () => client.getAccountPositionRisk()]
      ];
      const settled = await Promise.all(reads.map(async ([name, read]) => {
        try { return { name, status: "fulfilled", value: await readStep(name, read()) }; }
        catch (error) { return { name, status: "rejected", diagnosticCode: safeCode(error) }; }
      }));
      const failures = Object.fromEntries(settled
        .filter(item => item.status === "rejected")
        .map(item => [item.name, item.diagnosticCode]));
      if (Object.keys(failures).length) {
        const firstFailure = reads.map(([name]) => name).find(name => failures[name]);
        return json(503, {
          error: "LIVE_ACCOUNT_READ_UNAVAILABLE",
          diagnosticCode: failures[firstFailure],
          endpointDiagnostics: failures
        });
      }
      const values = Object.fromEntries(settled.map(item => [item.name, item.value]));
      const config = values.ACCOUNT_CONFIG;
      const balance = values.BALANCE;
      const positions = values.POSITIONS;
      const risk = values.POSITION_RISK;
      const valid = value => value?.source === "OKX_LIVE_PRIVATE_READ" &&
        value.mode === "live" && value.readOnly === true && Array.isArray(value.data);
      if (!valid(config) || !valid(balance) || !valid(positions) || !valid(risk) ||
          config.data.length !== 1 || !Array.isArray(balance.data[0]?.details) ||
          !Array.isArray(risk.data[0]?.posData)) {
        throw new Error("LIVE_ACCOUNT_READ_RESPONSE_INVALID");
      }
      return json(200, {
        status: "OK", mode: "live", readOnly: true, exchangeOrderWrites: false,
        observedAt: now, positionMode: config.data[0].posMode,
        balanceAssetCount: balance.data[0].details.length,
        positionsCount: positions.data.length,
        riskPositionCount: risk.data[0].posData.length
      });
    } catch (error) {
      return json(503, {
        error: "LIVE_ACCOUNT_READ_UNAVAILABLE",
        diagnosticCode: safeCode(error)
      });
    }
  };
}
