import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, webcrypto } from "node:crypto";
import { createOkxDemoWebCryptoSigner } from "../src/okx-demo-webcrypto-signer.js";

const now = 1800000000000;
const timestamp = new Date(now).toISOString();
const secretKey = "demo-secret-for-local-test";
const apiKey = "demo-api-key";
const passphrase = "demo-passphrase";
const path = "/api/v5/account/balance";

function signer(overrides = {}) {
  return createOkxDemoWebCryptoSigner({
    mode: "demo", readOnly: true, apiKey, secretKey, passphrase,
    cryptoProvider: webcrypto, clock: () => now, ...overrides
  });
}

test("Web Crypto signer matches the OKX HMAC-SHA256 Base64 test vector", async () => {
  const headers = await signer().signGet(path);
  const expected = createHmac("sha256", secretKey)
    .update(timestamp + "GET" + path)
    .digest("base64");
  assert.equal(headers["OK-ACCESS-SIGN"], expected);
  assert.equal(headers["OK-ACCESS-TIMESTAMP"], timestamp);
  assert.equal(headers["OK-ACCESS-KEY"], apiKey);
  assert.equal(headers["OK-ACCESS-PASSPHRASE"], passphrase);
  assert.equal(headers["x-simulated-trading"], "1");
  assert.equal(headers.accept, "application/json");
  assert.equal(Object.isFrozen(headers), true);
});

test("allows only account snapshots and fixed read-only order/algo lookup paths", async () => {
  const headers = await signer().signGet("/api/v5/account/account-position-risk?instType=SWAP");
  assert.equal(headers["x-simulated-trading"], "1");
  assert.equal((await signer().signGet("/api/v5/trade/order?instId=BTC-USDT-SWAP&clOrdId=demoOrder0001"))["x-simulated-trading"], "1");
  assert.equal((await signer().signGet("/api/v5/trade/order-algo?algoClOrdId=demoProtect0001"))["x-simulated-trading"], "1");
  assert.equal((await signer().signGet("/api/v5/account/config"))["x-simulated-trading"], "1");
  assert.equal((await signer().signGet("/api/v5/account/positions?instType=SWAP&instId=BTC-USDT-SWAP,ETH-USDT-SWAP"))["x-simulated-trading"], "1");
  assert.equal((await signer().signGet("/api/v5/account/leverage-info?instId=BTC-USDT-SWAP&mgnMode=isolated"))["x-simulated-trading"], "1");
  await assert.rejects(() => signer().signGet("/api/v5/trade/order?instId=BTC-USDT-SWAP&clOrdId=bad!"), /GET_PATH_NOT_ALLOWED/);
  await assert.rejects(() => signer().signGet("/api/v5/trade/order-algo?algoClOrdId=demoProtect0001&instId=BTC-USDT-SWAP"), /GET_PATH_NOT_ALLOWED/);
  await assert.rejects(() => signer().signGet("/api/v5/trade/order"), /GET_PATH_NOT_ALLOWED/);
  await assert.rejects(() => signer().signGet("/api/v5/trade/cancel-order"), /GET_PATH_NOT_ALLOWED/);
  await assert.rejects(() => signer().signGet("/api/v5/account/balance?ccy=USDT"), /GET_PATH_NOT_ALLOWED/);
  await assert.rejects(() => signer().signGet("https://openapi.okx.com/api/v5/account/balance"), /GET_PATH_NOT_ALLOWED/);
});

test("signs only fixed Demo fills and funding history GET queries with bounded numeric cursors",async()=>{
 const s=signer();
 const fills="/api/v5/trade/fills-history?instType=SWAP&instId=BTC-USDT-SWAP&limit=100&after=12345";
 const funding="/api/v5/account/bills-archive?instType=SWAP&instId=ETH-USDT-SWAP&ccy=USDT&mgnMode=isolated&ctType=linear&type=8&limit=50&after=12345";
 assert.equal((await s.signGet(fills))["x-simulated-trading"],"1");
 assert.equal((await s.signGet(funding))["x-simulated-trading"],"1");
 for(const bad of [
  "/api/v5/trade/fills-history?instType=SWAP&instId=BTC-USDT-SWAP&limit=100&after=abc",
  "/api/v5/trade/fills-history?instType=SWAP&instId=BTC-USDT-SWAP&limit=100&foo=bar",
  "/api/v5/account/bills-archive?instType=SWAP&instId=BTC-USDT-SWAP&ccy=USDT&mgnMode=cross&ctType=linear&type=8&limit=100",
  "/api/v5/account/bills-archive?instType=SWAP&instId=BTC-USDT-SWAP&ccy=USDT&mgnMode=isolated&ctType=linear&type=8&limit=100&after=1&after=2",
  "/api/v5/trade/fills-history?instType=SWAP&instId=BTC-USDT-SWAP&limit=101"
 ]) await assert.rejects(()=>s.signGet(bad),/GET_PATH_NOT_ALLOWED/);
});

test("allows a numeric ordId only on fills-history through the real Web Crypto signer", async () => {
 const s=signer();
 const fills="/api/v5/trade/fills-history?instType=SWAP&instId=BTC-USDT-SWAP&ordId=123456789012345678901234&limit=100";
 const headers=await s.signGet(fills);
 const expected=createHmac("sha256",secretKey).update(timestamp+"GET"+fills).digest("base64");
 assert.equal(headers["OK-ACCESS-SIGN"],expected);
 assert.equal(headers["x-simulated-trading"],"1");
 for(const bad of [
  "/api/v5/trade/fills-history?instType=SWAP&instId=BTC-USDT-SWAP&ordId=0&ordId=1&limit=100",
  "/api/v5/trade/fills-history?instType=SWAP&instId=BTC-USDT-SWAP&ordId=ord-1&limit=100",
  "/api/v5/trade/fills-history?instType=SWAP&instId=BTC-USDT-SWAP&ordId=1234567890123456789012345&limit=100",
  "/api/v5/trade/fills-history?instType=SWAP&instId=BTC-USDT-SWAP&ordId=1&foo=bar&limit=100",
  "/api/v5/account/bills-archive?instType=SWAP&instId=BTC-USDT-SWAP&ccy=USDT&mgnMode=isolated&ctType=linear&type=8&ordId=1&limit=100"
 ]) await assert.rejects(()=>s.signGet(bad),/GET_PATH_NOT_ALLOWED/);
});

test("allows bounded Demo child-order and attached-algo history reads through the real signer", async () => {
 const s=signer();
 const child="/api/v5/trade/order?instId=BTC-USDT-SWAP&ordId=123456789012345678901234";
 const algo="/api/v5/trade/orders-algo-history?instType=SWAP&instId=ETH-USDT-SWAP&ordType=conditional&state=effective&limit=100&after=1800000000000&before=1800000005000";
 for(const path of [child,algo]){
  const headers=await s.signGet(path);
  const expected=createHmac("sha256",secretKey).update(timestamp+"GET"+path).digest("base64");
  assert.equal(headers["OK-ACCESS-SIGN"],expected);
  assert.equal(headers["x-simulated-trading"],"1");
 }
 for(const bad of [
  "/api/v5/trade/order?instId=BTC-USDT-SWAP&ordId=bad-id",
  "/api/v5/trade/order?instId=BTC-USDT-SWAP&ordId=123&ordId=456",
  "/api/v5/trade/order?instId=BTC-USDT-SWAP&ordId=123&clOrdId=demoOrder0001",
  "/api/v5/trade/orders-algo-history?instType=SWAP&instId=BTC-USDT-SWAP&ordType=conditional&state=effective&limit=101",
  "/api/v5/trade/orders-algo-history?instType=SWAP&instId=BTC-USDT-SWAP&ordType=trigger&state=effective&limit=100",
  "/api/v5/trade/orders-algo-history?instType=SWAP&instId=BTC-USDT-SWAP&ordType=conditional&state=effective&limit=100&after=bad",
  "/api/v5/trade/orders-algo-history?instType=SWAP&instId=BTC-USDT-SWAP&ordType=conditional&state=effective&limit=100&after=1800000005000&before=1800000000000",
  "/api/v5/trade/orders-algo-history?instType=SWAP&instId=BTC-USDT-SWAP&ordType=conditional&state=effective&limit=100&foo=bar"
 ]) await assert.rejects(()=>s.signGet(bad),/GET_PATH_NOT_ALLOWED/);
});

test("fails closed for Live mode, non-read-only configuration, missing credentials and invalid clock", async () => {
  assert.throws(() => signer({ mode: "live" }), /DEMO_MODE_REQUIRED/);
  assert.throws(() => signer({ readOnly: false }), /READ_ONLY_MODE_REQUIRED/);
  assert.throws(() => signer({ apiKey: "" }), /CREDENTIALS_REQUIRED/);
  assert.throws(() => signer({ secretKey: " " }), /CREDENTIALS_REQUIRED/);
  await assert.rejects(() => signer({ clock: () => NaN }).signGet(path), /INVALID_CLOCK/);
  assert.throws(() => signer({ cryptoProvider: {} }), /WEB_CRYPTO_UNAVAILABLE/);
});
