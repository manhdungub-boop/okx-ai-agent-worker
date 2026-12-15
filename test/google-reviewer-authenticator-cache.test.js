import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import {
  GOOGLE_OIDC_ISSUER,
  GOOGLE_OIDC_JWKS_URI
} from "../src/google-reviewer-authenticator.js";
import {
  getCachedGoogleReviewerAuthenticator
} from "../src/google-reviewer-authenticator-cache.js";

const now = 1800000000000;
const clientId = "cache-isolate-test.apps.googleusercontent.com";
const reviewerSubject = "cache-reviewer-unique-subject";
const cryptoProvider = webcrypto;

const b64url = bytes => {
  const data = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  let binary = "";
  for (const byte of data) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/,"");
};

async function fixtureKeyPair() {
  const pair = await cryptoProvider.subtle.generateKey({
    name: "RSASSA-PKCS1-v1_5",
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: "SHA-256"
  }, true, ["sign", "verify"]);
  const jwk = await cryptoProvider.subtle.exportKey("jwk", pair.publicKey);
  Object.assign(jwk, { kid: "cache-test-key", use: "sig", alg: "RS256", key_ops: ["verify"] });
  return { pair, jwk };
}

async function signedGoogleToken(privateKey) {
  const header = b64url(JSON.stringify({ alg: "RS256", kid: "cache-test-key", typ: "JWT" }));
  const payload = b64url(JSON.stringify({
    iss: GOOGLE_OIDC_ISSUER,
    aud: clientId,
    sub: reviewerSubject,
    iat: Math.floor(now / 1000) - 1,
    exp: Math.floor(now / 1000) + 300
  }));
  const input = header + "." + payload;
  const signature = await cryptoProvider.subtle.sign(
    "RSASSA-PKCS1-v1_5", privateKey, new TextEncoder().encode(input)
  );
  return input + "." + b64url(new Uint8Array(signature));
}

test("reuses the Google verifier and JWKS cache across warm-isolate callbacks", async () => {
  const { pair, jwk } = await fixtureKeyPair();
  let jwksCalls = 0;
  const fetchImpl = async url => {
    assert.equal(url, GOOGLE_OIDC_JWKS_URI);
    jwksCalls += 1;
    return new Response(JSON.stringify({ keys: [jwk] }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  };
  const clock = () => now;
  const options = {
    clientId,
    allowedSubjects: [reviewerSubject],
    fetchImpl,
    cryptoProvider,
    clock
  };
  const firstAuthenticator = getCachedGoogleReviewerAuthenticator(options);
  const callbackAuthenticator = getCachedGoogleReviewerAuthenticator(options);
  assert.strictEqual(callbackAuthenticator, firstAuthenticator);

  const jwt = await signedGoogleToken(pair.privateKey);
  const makeRequest = () => new Request("https://preview.example.test/auth/google/live/callback", {
    headers: { authorization: "Bearer " + jwt }
  });
  const expected = { subject: reviewerSubject, roles: ["reviewer"] };
  assert.deepEqual(await firstAuthenticator(makeRequest()), expected);
  assert.deepEqual(await callbackAuthenticator(makeRequest()), expected);
  assert.equal(jwksCalls, 1);
});

test("does not reuse a cached verifier across different transport identities", () => {
  const fetchImpl = async () => new Response(JSON.stringify({ keys: [] }), {
    status: 200, headers: { "content-type": "application/json" }
  });
  const clock = () => now;
  const options = {
    clientId: "transport-cache-test.apps.googleusercontent.com",
    allowedSubjects: [reviewerSubject],
    fetchImpl,
    cryptoProvider,
    clock
  };
  const first = getCachedGoogleReviewerAuthenticator(options);
  const second = getCachedGoogleReviewerAuthenticator({
    ...options,
    fetchImpl: async () => new Response(JSON.stringify({ keys: [] }), {
      status: 200, headers: { "content-type": "application/json" }
    })
  });
  assert.notStrictEqual(second, first);
});
