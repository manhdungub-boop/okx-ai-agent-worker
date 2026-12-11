import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { createOkxLiveReadOnlySigner } from "../src/okx-live-readonly-signer.js";

const credentials = { apiKey: "test-key", secretKey: "test-secret", passphrase: "test-pass" };

test("Live signer requires explicit live read-only mode", () => {
  assert.throws(() => createOkxLiveReadOnlySigner({ mode: "demo", readOnly: true, ...credentials }), /LIVE_MODE_REQUIRED/);
  assert.throws(() => createOkxLiveReadOnlySigner({ mode: "live", readOnly: false, ...credentials }), /READ_ONLY_MODE_REQUIRED/);
});

test("Live signer marks production mode and signs only its fixed account GET allowlist", async () => {
  const signer = createOkxLiveReadOnlySigner({
    mode: "live", readOnly: true, ...credentials,
    cryptoProvider: webcrypto, clock: () => 1800000000000
  });
  const headers = await signer.signGet("/api/v5/account/balance");
  assert.equal(headers["OK-ACCESS-KEY"], credentials.apiKey);
  assert.equal(headers["OK-ACCESS-PASSPHRASE"], credentials.passphrase);
  assert.equal(headers["OK-ACCESS-TIMESTAMP"], new Date(1800000000000).toISOString());
  assert.equal(headers["x-simulated-trading"], "0");
  assert.match(headers["OK-ACCESS-SIGN"], /^[A-Za-z0-9+/]+=*$/);
  await assert.doesNotReject(() => signer.signGet("/api/v5/account/positions?instType=SWAP"));
  await assert.rejects(() => signer.signGet("/api/v5/trade/order"), /OKX_LIVE_GET_PATH_NOT_ALLOWED/);
  await assert.rejects(() => signer.signGet("/api/v5/account/balance?ccy=USDT"), /OKX_LIVE_GET_PATH_NOT_ALLOWED/);
});


test("Live read-only signer permits only validated order-detail GET lookups", async () => {
  const signer=createOkxLiveReadOnlySigner({mode:"live",readOnly:true,...credentials,cryptoProvider:webcrypto,clock:()=>1800000000000});
  await assert.doesNotReject(()=>signer.signGet("/api/v5/trade/order?instId=BTC-USDT-SWAP&clOrdId=LiveOrder0001"));
  await assert.doesNotReject(()=>signer.signGet("/api/v5/trade/order?instId=BTC-USDT-SWAP&ordId=123456789012345678"));
  await assert.doesNotReject(()=>signer.signGet("/api/v5/trade/order-algo?algoClOrdId=LiveProtect0001"));
  for (const path of [
    "/api/v5/trade/order?instId=BTC-USDT-SWAP&clOrdId=LiveOrder0001&ordId=123",
    "/api/v5/trade/order?instId=BTC-USDT-SWAP&ordId=not-numeric",
    "/api/v5/trade/order?instId=BTC-USDT-SWAP&ordId=1234567890123456789012345",
    "/api/v5/trade/order?instId=BTC-USDT-SWAP&ordId=123&ordId=456",
    "/api/v5/trade/order?instId=DOGE-USDT-SWAP&ordId=123",
    "/api/v5/trade/order?instId=DOGE-USDT-SWAP&clOrdId=LiveOrder0001",
    "/api/v5/trade/order-algo?algoClOrdId=LiveProtect0001&algoId=123",
    "/api/v5/trade/cancel-order?instId=BTC-USDT-SWAP&ordId=123",
    "/api/v5/trade/order-algo?algoClOrdId=Live%2FProtect0001"
  ]) await assert.rejects(signer.signGet(path),/OKX_LIVE_GET_PATH_NOT_ALLOWED/);
});


test("Live read-only signer allows isolated leverage info only for the two supported SWAP instruments", async () => {
  const signer=createOkxLiveReadOnlySigner({mode:"live",readOnly:true,...credentials,cryptoProvider:webcrypto,clock:()=>1800000000000});
  await assert.doesNotReject(()=>signer.signGet("/api/v5/account/leverage-info?instId=BTC-USDT-SWAP&mgnMode=isolated"));
  await assert.rejects(signer.signGet("/api/v5/account/leverage-info?instId=BTC-USDT-SWAP&mgnMode=cross"),/OKX_LIVE_GET_PATH_NOT_ALLOWED/);
  await assert.rejects(signer.signGet("/api/v5/account/leverage-info?instId=DOGE-USDT-SWAP&mgnMode=isolated"),/OKX_LIVE_GET_PATH_NOT_ALLOWED/);
});


test("Live read-only signer allows only bounded fills and USDT funding history queries", async () => {
  const signer=createOkxLiveReadOnlySigner({mode:"live",readOnly:true,...credentials,cryptoProvider:webcrypto,clock:()=>1800000000000});
  await assert.doesNotReject(()=>signer.signGet("/api/v5/trade/fills-history?instType=SWAP&instId=BTC-USDT-SWAP&limit=100"));
  await assert.doesNotReject(()=>signer.signGet("/api/v5/account/bills-archive?instType=SWAP&instId=ETH-USDT-SWAP&ccy=USDT&mgnMode=isolated&type=8&after=123456&limit=100"));
  for (const path of [
    "/api/v5/trade/fills-history?instType=SPOT&instId=BTC-USDT-SWAP&limit=100",
    "/api/v5/trade/fills-history?instType=SWAP&instId=BTC-USDT-SWAP&limit=100&before=123",
    "/api/v5/account/bills-archive?instType=SWAP&instId=BTC-USDT-SWAP&ccy=BTC&mgnMode=isolated&type=8&limit=100",
    "/api/v5/account/bills-archive?instType=SWAP&instId=BTC-USDT-SWAP&ccy=USDT&mgnMode=cross&type=8&limit=100",
    "/api/v5/account/bills-archive?instType=SWAP&instId=BTC-USDT-SWAP&ccy=USDT&mgnMode=isolated&type=2&limit=100"
  ]) await assert.rejects(signer.signGet(path),/OKX_LIVE_GET_PATH_NOT_ALLOWED/);
});


test("Live read-only signer allows only the SWAP pending-orders GET path",async()=>{
 const signer=createOkxLiveReadOnlySigner({mode:"live",readOnly:true,...credentials,cryptoProvider:webcrypto,clock:()=>1800000000000});
 await assert.doesNotReject(()=>signer.signGet("/api/v5/trade/orders-pending?instType=SWAP"));
 await assert.rejects(signer.signGet("/api/v5/trade/orders-pending?instType=SPOT"),/OKX_LIVE_GET_PATH_NOT_ALLOWED/);
});
