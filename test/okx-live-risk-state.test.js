import test from "node:test";
import assert from "node:assert/strict";
import {buildOkxLiveFuturesRiskState} from "../src/okx-live-risk-state.js";
const now=1800000000000;
const balance={source:"OKX_LIVE_PRIVATE_READ",mode:"live",readOnly:true,data:[{totalEq:"9999",details:[{ccy:"BTC",eq:"1"},{ccy:"USDT",eq:"48.5"}]}]};
const positions={source:"OKX_LIVE_PRIVATE_READ",mode:"live",readOnly:true,data:[{instType:"SWAP",instId:"BTC-USDT-SWAP",ccy:"USDT",mgnMode:"isolated",posSide:"long",pos:"0.01",lever:"2",margin:"5",liqPx:"57000",avgPx:"60000",markPx:"61000"}]};
const accountConfig={source:"OKX_LIVE_PRIVATE_READ",mode:"live",readOnly:true,data:[{acctLv:"2",posMode:"long_short_mode"}]};
const instruments={"BTC-USDT-SWAP":{instrumentId:"BTC-USDT-SWAP",contractType:"linear",settlementCurrency:"USDT",contractValue:0.01}};
const marketSnapshots={"BTC-USDT-SWAP":{instrumentId:"BTC-USDT-SWAP",markPrice:61000,marketDataTimestamp:now-1000}};
function run(o={}){return buildOkxLiveFuturesRiskState({mode:"live",balance,positions,accountConfig,instruments,marketSnapshots,now,...o});}
test("maps USDT equity and isolated positions into Futures Risk Engine state",()=>{const s=run();assert.equal(s.equityUsdt,48.5);assert.ok(Math.abs(s.openPositions[0].notionalUsdt-6.1)<1e-9);assert.equal(s.openPositions[0].marginUsdt,5);assert.equal(s.positionRisk[0].side,"long");assert.equal(s.positionRisk[0].liquidationPrice,57000);});
test("accepts empty positions",()=>{const s=run({positions:{...positions,data:[]}});assert.deepEqual(s.openPositions,[]);assert.equal(s.totalExposureUsdt,0);});
test("rejects Demo mode and untrusted snapshots",()=>{assert.throws(()=>run({mode:"demo"}),/LIVE_MODE_REQUIRED/);assert.throws(()=>run({balance:{...balance,mode:"demo"}}),/UNTRUSTED_BALANCE_SNAPSHOT/);assert.throws(()=>run({positions:{...positions,readOnly:false}}),/UNTRUSTED_POSITIONS_SNAPSHOT/);});
test("uses USDT eq rather than USD totalEq",()=>assert.equal(run().equityUsdt,48.5));
test("rejects missing or duplicate USDT rows",()=>{assert.throws(()=>run({balance:{...balance,data:[{details:[]}]}}),/USDT_EQUITY_MISSING_OR_AMBIGUOUS/);assert.throws(()=>run({balance:{...balance,data:[{details:[{ccy:"USDT",eq:"1"},{ccy:"USDT",eq:"2"}]}]}}),/USDT_EQUITY_MISSING_OR_AMBIGUOUS/);});
test("rejects unsupported account mode",()=>assert.throws(()=>run({accountConfig:{...accountConfig,data:[{acctLv:"3",posMode:"net_mode"}]}}),/OKX_ACCOUNT_MODE_NOT_SUPPORTED/));
test("rejects cross margin, excessive leverage and missing liquidation price",()=>{assert.throws(()=>run({positions:{...positions,data:[{...positions.data[0],mgnMode:"cross"}]}}),/CROSS_MARGIN_POSITION_BLOCKED/);assert.throws(()=>run({positions:{...positions,data:[{...positions.data[0],lever:"3"}]}}),/POSITION_LEVERAGE_LIMIT/);assert.throws(()=>run({positions:{...positions,data:[{...positions.data[0],liqPx:""}]}}),/OKX_LIVE_RISK_STATE_INVALID/);});
test("normalizes signed net-mode short position",()=>{const s=run({positions:{...positions,data:[{...positions.data[0],posSide:"net",pos:"-0.01"}]},accountConfig:{...accountConfig,data:[{acctLv:"2",posMode:"net_mode"}]}});assert.equal(s.positionRisk[0].side,"short");assert.equal(s.positionRisk[0].contracts,0.01);});
test("rejects account/position mode mismatches",()=>{assert.throws(()=>run({positions:{...positions,data:[{...positions.data[0],posSide:"net"}]}}),/POSITION_MODE_MISMATCH/);assert.throws(()=>run({positions:{...positions,data:[{...positions.data[0],posSide:"long"}]},accountConfig:{...accountConfig,data:[{acctLv:"2",posMode:"net_mode"}]}}),/POSITION_MODE_MISMATCH/);});
test("rejects non-USDT position margin currency",()=>assert.throws(()=>run({positions:{...positions,data:[{...positions.data[0],ccy:"BTC"}]}}),/POSITION_MARGIN_CURRENCY_NOT_USDT/));
test("rejects unsupported instruments and inverse metadata",()=>{assert.throws(()=>run({positions:{...positions,data:[{...positions.data[0],instId:"DOGE-USDT-SWAP"}]}}),/UNSUPPORTED_OPEN_POSITION/);assert.throws(()=>run({instruments:{"BTC-USDT-SWAP":{...instruments["BTC-USDT-SWAP"],contractType:"inverse"}}}),/INSTRUMENT_METADATA_UNTRUSTED/);});
test("rejects stale snapshots and mark-price divergence",()=>{assert.throws(()=>run({marketSnapshots:{"BTC-USDT-SWAP":{...marketSnapshots["BTC-USDT-SWAP"],marketDataTimestamp:now-30001}}}),/MARKET_SNAPSHOT_STALE/);assert.throws(()=>run({marketSnapshots:{"BTC-USDT-SWAP":{...marketSnapshots["BTC-USDT-SWAP"],markPrice:50000}}}),/POSITION_MARK_PRICE_DIVERGENCE/);});
test("rejects duplicate rows and malformed numbers",()=>{assert.throws(()=>run({positions:{...positions,data:[positions.data[0],positions.data[0]]}}),/DUPLICATE_POSITION_RECORD/);assert.throws(()=>run({positions:{...positions,data:[{...positions.data[0],margin:"NaN"}]}}),/OKX_LIVE_RISK_STATE_INVALID/);});
test("rejects missing market metadata",()=>{assert.throws(()=>run({instruments:{}}),/INSTRUMENT_METADATA_UNTRUSTED/);assert.throws(()=>run({marketSnapshots:{}}),/MARKET_SNAPSHOT_MISSING/);});

test("accepts distinct long and short rows for one instrument in hedge mode",()=>{
 const short={...positions.data[0],posSide:"short",pos:"0.005",margin:"2.5"};
 const s=run({positions:{...positions,data:[positions.data[0],short]}});
 assert.equal(s.openPositions.length,1);
 assert.equal(s.openPositions[0].instrumentId,"BTC-USDT-SWAP");
 assert.equal(s.openPositions[0].notionalUsdt,9.15);
 assert.equal(s.openPositions[0].marginUsdt,7.5);
 assert.equal(s.positionRisk.length,2);
 assert.deepEqual(s.positionRisk.map(p=>p.side),["long","short"]);
 assert.equal(s.totalExposureUsdt,9.15);
});
