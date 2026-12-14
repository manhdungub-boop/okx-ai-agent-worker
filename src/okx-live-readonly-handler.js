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

function summarizeOkxApiKeyPermissions(raw) {
  const denied = Object.freeze({ verified: false, read: false, trade: false, withdraw: false });
  if (typeof raw !== "string") return denied;
  const entries = raw.split(",").map(value => value.trim()).filter(Boolean);
  if (entries.join(",") !== raw) return denied;
  const allowed = new Set(["read_only", "trade", "withdraw"]);
  if (!entries.length || new Set(entries).size !== entries.length || entries.some(value => !allowed.has(value))) return denied;
  const permissions = new Set(entries);
  return Object.freeze({ verified: true, read: permissions.has("read_only"), trade: permissions.has("trade"), withdraw: permissions.has("withdraw") });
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
    const keys = ["OKX_LIVE_READONLY_API_KEY", "OKX_LIVE_READONLY_SECRET_KEY", "OKX_LIVE_READONLY_PASSPHRASE"];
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
        apiKey: env.OKX_LIVE_READONLY_API_KEY,
        secretKey: env.OKX_LIVE_READONLY_SECRET_KEY,
        passphrase: env.OKX_LIVE_READONLY_PASSPHRASE,
        cryptoProvider, clock
      });
      const client = clientFactory({ mode: "live", readOnly: true, signer, fetchImpl, timeoutMs: 5000 });
      // Verify the dedicated key's actual OKX permission before reading any other
      // account data. A key with Trade or Withdraw scope is not accepted as read-only.
      const config = await readStep("ACCOUNT_CONFIG", client.getAccountConfig());
      const valid = value => value?.source === "OKX_LIVE_PRIVATE_READ" &&
        value.mode === "live" && value.readOnly === true && Array.isArray(value.data);
      if (!valid(config) || config.data.length !== 1) {
        throw new Error("LIVE_ACCOUNT_READ_RESPONSE_INVALID");
      }
      const permissions = summarizeOkxApiKeyPermissions(config.data[0].perm);
      if (config.data[0].perm !== "read_only" || !permissions.verified || !permissions.read || permissions.trade || permissions.withdraw) {
        return json(503, {
          error: "LIVE_ACCOUNT_READ_UNAVAILABLE",
          diagnosticCode: "LIVE_READONLY_KEY_PERMISSION_INVALID",
          apiKeyPermissions: permissions
        });
      }
      const reads = [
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
      const balance = values.BALANCE;
      const positions = values.POSITIONS;
      const risk = values.POSITION_RISK;
      if (!valid(config) || !valid(balance) || !valid(positions) || !valid(risk) ||
          config.data.length !== 1 || !Array.isArray(balance.data[0]?.details) ||
          !Array.isArray(risk.data[0]?.posData)) {
        throw new Error("LIVE_ACCOUNT_READ_RESPONSE_INVALID");
      }
      return json(200, {
        status: "OK", mode: "live", readOnly: true, exchangeOrderWrites: false,
        observedAt: now, positionMode: config.data[0].posMode,
        apiKeyPermissions: permissions,
        balanceAssetCount: balance.data[0].details.length,
        positionsCount: positions.data.length,
        riskPositionCount: risk.data[0].posData.length
      });
    } catch (error) {
      const diagnosticCode = safeCode(error);
      return json(503, {
        error: "LIVE_ACCOUNT_READ_UNAVAILABLE",
        diagnosticCode,
        ...(diagnosticCode.startsWith("LIVE_READ_ACCOUNT_CONFIG_")
          ? { endpointDiagnostics: { ACCOUNT_CONFIG: diagnosticCode } } : {})
      });
    }
  };
}


/**
 * Reviewer-only diagnostic for distinguishing Live and Demo OKX API key environments.
 * Performs only GET /account/config requests and never returns credential values.
 */
export function createOkxLiveCredentialEnvironmentDiagnosticHandler({
  env, authenticateRequest, fetchImpl = globalThis.fetch,
  cryptoProvider = globalThis.crypto, clock = () => Date.now(),
  signerFactory = createOkxLiveReadOnlySigner,
  clientFactory = createOkxLiveReadOnlyClient
} = {}) {
  if (typeof authenticateRequest !== "function" || typeof signerFactory !== "function" ||
      typeof clientFactory !== "function" || typeof fetchImpl !== "function" || typeof clock !== "function") {
    throw new Error("LIVE_CREDENTIAL_DIAGNOSTIC_CONFIGURATION_INVALID");
  }
  return async function handleLiveCredentialEnvironmentDiagnostic(request) {
    if (request?.method !== "GET") return json(405, { error: "METHOD_NOT_ALLOWED" });
    let reviewer = null;
    try { reviewer = await authenticateRequest(request); } catch { reviewer = null; }
    if (!reviewer || !Array.isArray(reviewer.roles) || !reviewer.roles.includes("reviewer")) {
      return json(401, { error: "REVIEWER_AUTHENTICATION_REQUIRED" });
    }
    const live = { apiKey: env?.OKX_LIVE_READONLY_API_KEY, secretKey: env?.OKX_LIVE_READONLY_SECRET_KEY, passphrase: env?.OKX_LIVE_READONLY_PASSPHRASE };
    const demo = { apiKey: env?.OKX_DEMO_API_KEY, secretKey: env?.OKX_DEMO_SECRET_KEY, passphrase: env?.OKX_DEMO_PASSPHRASE };
    const complete = credentials => Object.values(credentials).every(value => text(value));
    const diagnostics = {};
    async function readWithFlag(name, credentials, simulatedTrading, requireReadOnly = false) {
      if (!complete(credentials)) { diagnostics[name] = "CREDENTIALS_MISSING"; return; }
      try {
        const signer = signerFactory({
          mode: "live", readOnly: true, ...credentials, cryptoProvider, clock
        });
        const flaggedFetch = async (url, init = {}) => {
          const headers = new Headers(init.headers || {});
          headers.set("x-simulated-trading", simulatedTrading);
          return fetchImpl(url, { ...init, headers });
        };
        const client = clientFactory({ mode: "live", readOnly: true, signer, fetchImpl: flaggedFetch, timeoutMs: 5000 });
        const snapshot = await client.getAccountConfig();
        if (snapshot?.source !== "OKX_LIVE_PRIVATE_READ" || snapshot.mode !== "live" ||
            snapshot.readOnly !== true || !Array.isArray(snapshot.data)) {
          throw new Error("LIVE_ACCOUNT_READ_RESPONSE_INVALID");
        }
        if (requireReadOnly && (snapshot.data.length !== 1 || snapshot.data[0]?.perm !== "read_only")) {
          throw new Error("LIVE_API_KEY_PERMISSION_NOT_READ_ONLY");
        }
        diagnostics[name] = "OK";
      } catch (error) { diagnostics[name] = safeCode(error); }
    }
    // The control proves the Demo key and Demo header pair work; the two Live-key probes
    // reveal whether the configured Live credentials actually belong to Demo instead.
    await readWithFlag("DEMO_KEY_WITH_DEMO_HEADER", demo, "1");
    await readWithFlag("LIVE_KEY_WITH_LIVE_HEADER", live, "0", true);
    await readWithFlag("LIVE_KEY_WITH_DEMO_HEADER", live, "1", true);
    const credentialsMatchDemo = complete(live) && complete(demo) &&
      live.apiKey === demo.apiKey && live.secretKey === demo.secretKey && live.passphrase === demo.passphrase;
    return json(200, {
      status: "DIAGNOSTIC_COMPLETE", mode: "live", readOnly: true, exchangeOrderWrites: false,
      liveCredentialsPresent: complete(live), demoCredentialsPresent: complete(demo),
      liveCredentialsMatchDemo: credentialsMatchDemo, diagnostics
    });
  };
}
