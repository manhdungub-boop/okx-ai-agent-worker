const __name = (fn) => fn;
var GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
var DEFAULT_TIMEOUT_MS = 8e3;
var DEFAULT_MAX_RESPONSE_BYTES = 16 * 1024;
function fail17(code) {
  throw new Error(code);
}
__name(fail17, "fail");
function safeNetworkDiagnosticCode(error, aborted = false) {
  if (aborted || error?.name === "AbortError") return "timeout";
  const rawCode = error?.cause?.code ?? error?.code;
  const codes = /* @__PURE__ */ new Map([
    ["ECONNRESET", "network_econnreset"],
    ["ECONNREFUSED", "network_econnrefused"],
    ["ENOTFOUND", "network_enotfound"],
    ["EAI_AGAIN", "network_eai_again"],
    ["ETIMEDOUT", "network_etimedout"],
    ["UND_ERR_CONNECT_TIMEOUT", "network_connect_timeout"],
    ["UND_ERR_HEADERS_TIMEOUT", "network_headers_timeout"],
    ["UND_ERR_SOCKET", "network_socket_error"],
    ["ERR_TLS_CERT_ALTNAME_INVALID", "network_tls_certificate_error"],
    ["ERR_SSL_PROTOCOL_ERROR", "network_tls_protocol_error"]
  ]);
  if (typeof rawCode === "string" && codes.has(rawCode)) return codes.get(rawCode);
  const causeMessage = typeof error?.cause?.message === "string" ? error.cause.message.toLowerCase() : "";
  if (causeMessage.includes("enotfound")) return "network_enotfound";
  if (causeMessage.includes("eai_again")) return "network_eai_again";
  if (causeMessage.includes("econnrefused")) return "network_econnrefused";
  if (causeMessage.includes("econnreset") || causeMessage.includes("socket hang up") || causeMessage.includes("connection reset")) return "network_econnreset";
  if (/connect(?:ion)? timeout|timed out/.test(causeMessage)) return "network_connect_timeout";
  if (/tls|ssl|certificate/.test(causeMessage)) return "network_tls_protocol_error";
  const errorMessage = typeof error?.message === "string" ? error.message.toLowerCase() : "";
  if (errorMessage.includes("fetch failed") || errorMessage.includes("failed to fetch") || errorMessage.includes("network request failed") || errorMessage.includes("networkerror")) return "network_fetch_failed";
  if (errorMessage.includes("invalid url") || errorMessage.includes("absolute url")) return "network_invalid_url";
  if (errorMessage.includes("redirect")) return "network_redirect_policy_error";
  if (errorMessage.includes("cache")) return "network_cache_policy_error";
  if (errorMessage.includes("duplex")) return "network_request_init_error";
  if (error?.cause && typeof error.cause === "object") return "network_cause_error";
  if (error?.name === "TypeError") return "network_type_error";
  return "network_error";
}
__name(safeNetworkDiagnosticCode, "safeNetworkDiagnosticCode");
function failWithDiagnostic(code, diagnosticCode) {
  const error = new Error(code);
  if (/^(?:provider_(?:invalid_grant|invalid_client|unauthorized_client|redirect_uri_mismatch|access_denied|invalid_request|unsupported_grant_type)|network_(?:error|type_error|cause_error|fetch_failed|invalid_url|redirect_policy_error|cache_policy_error|request_init_error|econnreset|econnrefused|enotfound|eai_again|etimedout|connect_timeout|headers_timeout|socket_error|tls_certificate_error|tls_protocol_error)|timeout|http_status_[1-5][0-9]{2}|invalid_content_type|invalid_success_response|response_read_error)$/.test(diagnosticCode)) {
    Object.defineProperty(error, "diagnosticCode", { value: diagnosticCode, enumerable: false });
  }
  throw error;
}
__name(failWithDiagnostic, "failWithDiagnostic");
async function probeGoogleTokenEndpoint({ fetchImpl = globalThis.fetch, timeoutMs = 5e3 } = {}) {
  if (typeof fetchImpl !== "function" || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 1e4 || typeof AbortController !== "function") {
    return Object.freeze({ reachable: false, code: "probe_configuration_invalid" });
  }
  const controller = new AbortController();
  let timer;
  try {
    const request = fetchImpl(GOOGLE_TOKEN_ENDPOINT, {
      method: "POST",
      redirect: "manual",
      cache: "no-store",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "",
      signal: controller.signal
    });
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error("timeout"));
      }, timeoutMs);
    });
    const response = await Promise.race([request, timeout]);
    if (!response || typeof response.status !== "number") {
      cancelQuietly(response?.body);
      return Object.freeze({ reachable: false, code: "invalid_probe_response" });
    }
    const status = response.status;
    cancelQuietly(response.body);
    return Object.freeze({ reachable: true, status });
  } catch (error) {
    return Object.freeze({ reachable: false, code: safeNetworkDiagnosticCode(error, error?.message === "timeout") });
  } finally {
    if (timer !== void 0) clearTimeout(timer);
  }
}
__name(probeGoogleTokenEndpoint, "probeGoogleTokenEndpoint");
function cancelQuietly(target) {
  try {
    const pending = target?.cancel?.();
    if (pending && typeof pending.then === "function") void pending.catch(() => {
    });
  } catch {
  }
}
__name(cancelQuietly, "cancelQuietly");
function encodeBase64Url(bytes) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let output = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const a = bytes[index];
    const hasB = index + 1 < bytes.length;
    const hasC = index + 2 < bytes.length;
    const b = hasB ? bytes[index + 1] : 0;
    const c = hasC ? bytes[index + 2] : 0;
    output += alphabet[a >> 2];
    output += alphabet[(a & 3) << 4 | b >> 4];
    if (hasB) output += alphabet[(b & 15) << 2 | c >> 6];
    if (hasC) output += alphabet[c & 63];
  }
  return output;
}
__name(encodeBase64Url, "encodeBase64Url");
function secureRandomBytes(cryptoProvider, length = 32) {
  if (!cryptoProvider || typeof cryptoProvider.getRandomValues !== "function" || !cryptoProvider.subtle || typeof cryptoProvider.subtle.digest !== "function") {
    fail17("CRYPTO_UNAVAILABLE");
  }
  try {
    return cryptoProvider.getRandomValues(new Uint8Array(length));
  } catch {
    fail17("CRYPTO_UNAVAILABLE");
  }
}
__name(secureRandomBytes, "secureRandomBytes");
async function createS256Challenge(verifier, cryptoProvider = globalThis.crypto) {
  if (typeof verifier !== "string" || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || !cryptoProvider?.subtle || typeof cryptoProvider.subtle.digest !== "function") {
    fail17("INVALID_PKCE_VERIFIER");
  }
  try {
    const digest = await cryptoProvider.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(verifier)
    );
    return encodeBase64Url(new Uint8Array(digest));
  } catch {
    fail17("CRYPTO_UNAVAILABLE");
  }
}
__name(createS256Challenge, "createS256Challenge");
async function createPkceTransaction({ cryptoProvider = globalThis.crypto } = {}) {
  const state = encodeBase64Url(secureRandomBytes(cryptoProvider));
  const nonce = encodeBase64Url(secureRandomBytes(cryptoProvider));
  const verifier = encodeBase64Url(secureRandomBytes(cryptoProvider));
  const challenge = await createS256Challenge(verifier, cryptoProvider);
  return Object.freeze({ state, nonce, verifier, challenge, challengeMethod: "S256" });
}
__name(createPkceTransaction, "createPkceTransaction");
async function readBoundedBody(response, maxBytes, signal) {
  if (!response.body || typeof response.body.getReader !== "function") {
    fail17("GOOGLE_TOKEN_EXCHANGE_FAILED");
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  const cancelOnAbort = /* @__PURE__ */ __name(() => cancelQuietly(reader), "cancelOnAbort");
  if (signal) {
    if (signal.aborted) cancelOnAbort();
    else signal.addEventListener("abort", cancelOnAbort, { once: true });
  }
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
        }
        fail17("GOOGLE_TOKEN_EXCHANGE_FAILED");
      }
      chunks.push(value);
    }
  } finally {
    if (signal) signal.removeEventListener("abort", cancelOnAbort);
    try {
      reader.releaseLock();
    } catch {
    }
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    fail17("GOOGLE_TOKEN_EXCHANGE_FAILED");
  }
}
__name(readBoundedBody, "readBoundedBody");
async function exchangeGoogleAuthorizationCode({
  code,
  verifier,
  redirectUri,
  clientId,
  clientSecret,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES
} = {}) {
  if (typeof code !== "string" || !code.trim() || code.length > 4096 || typeof verifier !== "string" || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || typeof redirectUri !== "string" || redirectUri.length > 2048 || !redirectUri.startsWith("https://") || typeof clientId !== "string" || !clientId.trim() || clientId.length > 512 || typeof clientSecret !== "string" || !clientSecret || clientSecret.length > 1024 || typeof fetchImpl !== "function" || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 15e3 || !Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 32 || maxResponseBytes > 32 * 1024 || typeof AbortController !== "function") {
    fail17("INVALID_GOOGLE_TOKEN_EXCHANGE_INPUT");
  }
  const controller = new AbortController();
  let timer;
  try {
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
      client_id: clientId,
      client_secret: clientSecret
    }).toString();
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error("timeout"));
      }, timeoutMs);
    });
    const exchange = (async () => {
      let response;
      try {
        response = await fetchImpl(GOOGLE_TOKEN_ENDPOINT, {
          method: "POST",
          redirect: "manual",
          cache: "no-store",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body,
          signal: controller.signal
        });
      } catch (error) {
        failWithDiagnostic("GOOGLE_TOKEN_EXCHANGE_FAILED", safeNetworkDiagnosticCode(error, controller.signal.aborted));
      }
      if (!response || response.redirected === true || typeof response.headers?.get !== "function") {
        cancelQuietly(response?.body);
        fail17("GOOGLE_TOKEN_EXCHANGE_FAILED");
      }
      if (response.status >= 300 && response.status < 400) {
        cancelQuietly(response.body);
        failWithDiagnostic("GOOGLE_TOKEN_EXCHANGE_FAILED", `http_status_${response.status}`);
      }
      const contentType = response.headers.get("content-type") || "";
      if (response.status !== 200) {
        if (!/^application\/json(?:\s*;|\s*$)/i.test(contentType)) {
          cancelQuietly(response.body);
          failWithDiagnostic("GOOGLE_TOKEN_EXCHANGE_FAILED", "http_status_" + response.status);
        }
        const errorText = await readBoundedBody(response, maxResponseBytes, controller.signal);
        let providerError;
        try {
          providerError = JSON.parse(errorText)?.error;
        } catch {
        }
        const allowedErrors = /* @__PURE__ */ new Set([
          "invalid_grant",
          "invalid_client",
          "unauthorized_client",
          "redirect_uri_mismatch",
          "access_denied",
          "invalid_request",
          "unsupported_grant_type"
        ]);
        if (typeof providerError === "string" && allowedErrors.has(providerError)) {
          fail17("GOOGLE_TOKEN_EXCHANGE_" + providerError.toUpperCase());
        }
        failWithDiagnostic("GOOGLE_TOKEN_EXCHANGE_FAILED", "http_status_" + response.status);
      }
      if (!/^application\/json(?:\s*;|\s*$)/i.test(contentType)) {
        cancelQuietly(response.body);
        failWithDiagnostic("GOOGLE_TOKEN_EXCHANGE_FAILED", "invalid_content_type");
      }
      const text5 = await readBoundedBody(response, maxResponseBytes, controller.signal);
      let parsed;
      try {
        parsed = JSON.parse(text5);
      } catch {
        failWithDiagnostic("GOOGLE_TOKEN_EXCHANGE_FAILED", "invalid_success_response");
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || typeof parsed.id_token !== "string" || !parsed.id_token || parsed.id_token.length > 8192) {
        failWithDiagnostic("GOOGLE_TOKEN_EXCHANGE_FAILED", "invalid_success_response");
      }
      return parsed;
    })();
    const result = await Promise.race([exchange, timeout]);
    return result;
  } catch (error) {
    if (typeof error?.message === "string" && /^GOOGLE_TOKEN_EXCHANGE_(?:INVALID_GRANT|INVALID_CLIENT|UNAUTHORIZED_CLIENT|REDIRECT_URI_MISMATCH|ACCESS_DENIED|INVALID_REQUEST|UNSUPPORTED_GRANT_TYPE)$/.test(error.message)) {
      failWithDiagnostic(error.message, "provider_" + error.message.slice("GOOGLE_TOKEN_EXCHANGE_".length).toLowerCase());
    }
    if (error?.message === "timeout") {
      failWithDiagnostic("GOOGLE_TOKEN_EXCHANGE_FAILED", "timeout");
    }
    if (typeof error?.diagnosticCode === "string") {
      failWithDiagnostic("GOOGLE_TOKEN_EXCHANGE_FAILED", error.diagnosticCode);
    }
    fail17("GOOGLE_TOKEN_EXCHANGE_FAILED");
  } finally {
    if (timer !== void 0) clearTimeout(timer);
  }
}
__name(exchangeGoogleAuthorizationCode, "exchangeGoogleAuthorizationCode");
export { createS256Challenge, createPkceTransaction, exchangeGoogleAuthorizationCode, probeGoogleTokenEndpoint };
