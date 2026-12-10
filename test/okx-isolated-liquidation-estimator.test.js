import test from "node:test";
import assert from "node:assert/strict";
import { estimateOkxIsolatedUsdtSwapLiquidation } from "../src/okx-isolated-liquidation-estimator.js";

const tiers={
 mode:"demo",readOnly:true,source:"OKX_PUBLIC_REST",authenticated:false,
 instrumentId:"BTC-USDT-SWAP",tdMode:"isolated",
 data:[
  {uly:"BTC-USDT",tier:"1",minSz:"0",maxSz:"100",mmr:"0.005",imr:"0.01",maxLever:"100"},
  {uly:"BTC-USDT",tier:"2",minSz:"100",maxSz:"1000",mmr:"0.01",imr:"0.02",maxLever:"50"}
 ]
};
const base={
 instrumentId:"BTC-USDT-SWAP",contracts:"1",contractValue:"0.0001",
 entryPrice:"50000",leverage:2,marginMode:"isolated",positionMode:"net_mode",tiers
};

test("estimates long liquidation from verified tier MMR and conservative fee reserve",()=>{
 const result=estimateOkxIsolatedUsdtSwapLiquidation({...base,side:"long"});
 assert.ok(result.estimatedLiquidationPrice>0);
 assert.ok(result.estimatedLiquidationPrice<50000);
 assert.equal(result.tier,1);
 assert.equal(result.maintenanceMarginRate,0.005);
 assert.equal(result.liquidationFeeRateReserve,0.001);
 assert.equal(result.source,"OKX_ISOLATED_USDT_TIER_FORMULA");
});

test("estimates short liquidation on the correct side of entry",()=>{
 const result=estimateOkxIsolatedUsdtSwapLiquidation({...base,side:"short"});
 assert.ok(result.estimatedLiquidationPrice>50000);
});

test("selects higher tier at exact boundary and blocks leverage above tier max",()=>{
 const boundary=estimateOkxIsolatedUsdtSwapLiquidation({...base,contracts:"100",side:"long"});
 assert.equal(boundary.tier,2);
 assert.throws(()=>estimateOkxIsolatedUsdtSwapLiquidation({...base,contracts:"100",leverage:51,side:"long"}),/POSITION_TIER_LEVERAGE_EXCEEDED/);
});

test("fails closed on untrusted, wrong instrument, incomplete or ambiguous tier data",()=>{
 assert.throws(()=>estimateOkxIsolatedUsdtSwapLiquidation({...base,side:"long",tiers:{...tiers,source:"caller"}}),/TRUSTED_POSITION_TIERS_REQUIRED/);
 assert.throws(()=>estimateOkxIsolatedUsdtSwapLiquidation({...base,side:"long",tiers:{...tiers,instrumentId:"ETH-USDT-SWAP"}}),/TRUSTED_POSITION_TIERS_REQUIRED/);
 assert.throws(()=>estimateOkxIsolatedUsdtSwapLiquidation({...base,side:"long",tiers:{...tiers,data:[]}}),/TRUSTED_POSITION_TIERS_REQUIRED/);
 assert.throws(()=>estimateOkxIsolatedUsdtSwapLiquidation({...base,side:"long",tiers:{...tiers,data:[...tiers.data,...tiers.data]}}),/POSITION_TIER_TABLE_AMBIGUOUS/);
});


test("accepts separately tagged Live public position tiers", () => {
  const liveTiers={...tiers,mode:"live"};
  const result=estimateOkxIsolatedUsdtSwapLiquidation({...base,side:"long",tiers:liveTiers});
  assert.ok(result.estimatedLiquidationPrice>0);
});
