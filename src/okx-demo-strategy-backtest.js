import { applyOkxRealizedFundingToTrade } from "./okx-demo-realized-funding.js";
const ALLOWED = new Set(["BTC-USDT-SWAP","ETH-USDT-SWAP"]);
const BAR_MS = 300000;
function fail(code){throw new Error(code);}
const finite = value => typeof value==="number" && Number.isFinite(value);
function parseCandles(payload,instrumentId){
 if(!ALLOWED.has(instrumentId)||payload?.code!=="0"||!Array.isArray(payload.data)||
    payload.source!=="OKX_PUBLIC_REST"||payload.authenticated!==false||
    payload.instrumentId!==instrumentId||payload.bar!=="5m") fail("TRUSTED_HISTORY_CANDLES_REQUIRED");
 const map=new Map();
 for(const row of payload.data){
  if(!Array.isArray(row)||row.length<9||typeof row[0]!=="string"||!/^\d{13}$/.test(row[0])||String(row[8])!=="1")continue;
  const [ts,o,h,l,c,v]=row.slice(0,6).map(Number);
  if(![ts,o,h,l,c,v].every(finite)||ts<=0||ts%BAR_MS!==0||o<=0||h<=0||l<=0||c<=0||v<0||
    h<Math.max(o,c,l)||l>Math.min(o,c,h))fail("HISTORICAL_CANDLE_INVALID");
  if(map.has(ts))fail("HISTORICAL_CANDLE_DUPLICATE_TIMESTAMP");
  map.set(ts,{ts,open:o,high:h,low:l,close:c,volume:v});
 }
 const candles=[...map.values()].sort((a,b)=>a.ts-b.ts);
 if(candles.length<500||candles.length>30000)fail("HISTORICAL_CANDLE_COUNT_INVALID");
 for(let i=1;i<candles.length;i++)if(candles[i].ts-candles[i-1].ts!==BAR_MS)fail("HISTORICAL_CANDLE_GAP");
 return candles;
}
function indicators(candles){
 const n=candles.length,ema9=new Array(n),ema21=new Array(n),rsi14=new Array(n).fill(null),atr14=new Array(n).fill(null);
 const a9=2/10,a21=2/22;
 ema9[0]=ema21[0]=candles[0].close;
 let gains=0,losses=0,trSum=0;
 for(let i=1;i<n;i++){
  const c=candles[i],p=candles[i-1];
  ema9[i]=c.close*a9+ema9[i-1]*(1-a9);
  ema21[i]=c.close*a21+ema21[i-1]*(1-a21);
  const change=c.close-p.close;
  if(i<=14){if(change>0)gains+=change;else losses-=change;}
  else if(i===15){gains/=14;losses/=14;if(change>0)gains=(gains*13+change)/14;else losses=(losses*13-change)/14;}
  else {if(change>0)gains=(gains*13+change)/14;else losses=(losses*13-change)/14;}
  if(i>=14){const rs=losses===0?(gains===0?1e9:1e9):gains/losses;rsi14[i]=losses===0?(gains===0?50:100):100-100/(1+rs);}
  const tr=Math.max(c.high-c.low,Math.abs(c.high-p.close),Math.abs(c.low-p.close));
  if(i<=14){trSum+=tr;if(i===14)trSum/=14;}
  else trSum=(trSum*13+tr)/14;
  if(i>=14)atr14[i]=trSum;
 }
 return {ema9,ema21,rsi14,atr14};
}
function runSegment(candles,ind,start,end,config,fundingContext){
 const trades=[];let i=Math.max(start,30);
 while(i<end-1){
  const prev=i-1,cur=i, rsi=ind.rsi14[cur],atr=ind.atr14[cur];
  const cross=ind.ema9[prev]<=ind.ema21[prev]&&ind.ema9[cur]>ind.ema21[cur];
  const momentum=(candles[cur].close/candles[prev].close)-1;
  if(!cross||!finite(rsi)||rsi<50||rsi>68||momentum<=0||!finite(atr)||atr<=0){i++;continue;}
  const entryIndex=cur+1,entry=candles[entryIndex].open;
  const stop=entry-config.stopAtr*atr,target=entry+config.targetAtr*atr;
  if(stop<=0){i++;continue;}
  const last=Math.min(end-1,entryIndex+config.maxHoldingBars);
  let exitIndex=last,exitPrice=candles[last].close,reason="TIME_EXIT";
  for(let j=entryIndex;j<=last;j++){
   const c=candles[j];
   // Conservative intrabar ordering: if both barriers trade, assume stop first.
   if(c.low<=stop){exitIndex=j;exitPrice=Math.min(c.open,stop);reason="STOP";break;}
   if(c.high>=target){exitIndex=j;exitPrice=Math.max(c.open,target);reason="TAKE_PROFIT";break;}
   if(j>entryIndex&&ind.ema9[j]<ind.ema21[j]){exitIndex=j;exitPrice=c.close;reason="TREND_EXIT";break;}
  }
  const grossReturn=exitPrice/entry-1;
  const netReturn=grossReturn-config.roundTripFeeRate-config.roundTripSlippageRate;
  const exitTimestamp=(reason==="TIME_EXIT"||reason==="TREND_EXIT")?candles[exitIndex].ts+BAR_MS:candles[exitIndex].ts;
  const baseTrade={instrumentId:config.instrumentId,side:"long",entryTimestamp:candles[entryIndex].ts,
   exitTimestamp,entryPrice:entry,exitPrice,stopPrice:stop,targetPrice:target,reason,
   grossReturnPct:grossReturn*100,netReturnPct:netReturn*100,holdingBars:exitIndex-entryIndex};
  const funding=applyOkxRealizedFundingToTrade(baseTrade,fundingContext);
  trades.push(Object.freeze({...baseTrade,...funding}));
  i=Math.max(i+1,exitIndex+1);
 }
 return trades;
}
function metrics(trades){
 let equity=1,peak=1,maxDrawdown=0,gains=0,losses=0,sum=0,wins=0;
 for(const trade of trades){
  const r=trade.netReturnPct/100;sum+=r;if(r>0){wins++;gains+=r;}else losses+=Math.abs(r);
  equity*=1+r;peak=Math.max(peak,equity);maxDrawdown=Math.max(maxDrawdown,(peak-equity)/peak);
 }
 return Object.freeze({tradeCount:trades.length,winRate:trades.length?wins/trades.length:0,
  expectancyPct:trades.length?sum/trades.length*100:0,profitFactor:losses>0?gains/losses:gains>0?999:0,
  totalReturnPct:(equity-1)*100,maxDrawdownPct:maxDrawdown*100});
}

/**
 * Long-only EMA(9/21) crossover research backtest on 5m closed candles.
 * Entry is next-candle open; stop is 1.5 ATR; target is 3 ATR.
 * When stop and target occur inside the same candle, stop is assumed first.
 * Costs are deducted on every round trip. No order or approval methods exist.
 */
export function runOkxDemoStrategyBacktest({mode,instrumentId,payload,clock=()=>Date.now(),
 fundingHistory,markPriceHistory,contractSpec,
 trainFraction=0.7,roundTripFeeRate=0.001,roundTripSlippageRate=0.001,
 stopAtr=1.5,targetAtr=3,maxHoldingBars=48,minOutOfSampleTrades=30,
 minProfitFactor=1.2,maxOutOfSampleDrawdownPct=5}={}){
 if(mode!=="demo")fail("DEMO_MODE_REQUIRED");
 if(typeof clock!=="function"||!finite(trainFraction)||trainFraction<0.5||trainFraction>0.85||
   !finite(roundTripFeeRate)||roundTripFeeRate<0||roundTripFeeRate>0.02||
   !finite(roundTripSlippageRate)||roundTripSlippageRate<0||roundTripSlippageRate>0.02||
   !finite(stopAtr)||stopAtr<=0||!finite(targetAtr)||targetAtr<=stopAtr||
   !Number.isSafeInteger(maxHoldingBars)||maxHoldingBars<1||maxHoldingBars>500||
   !Number.isSafeInteger(minOutOfSampleTrades)||minOutOfSampleTrades<1||
   !finite(minProfitFactor)||minProfitFactor<=0||!finite(maxOutOfSampleDrawdownPct)||maxOutOfSampleDrawdownPct<=0)
  fail("INVALID_BACKTEST_CONFIGURATION");
 const candles=parseCandles(payload,instrumentId),now=clock();
 const fundingContext={fundingHistory,markPriceHistory,contractSpec,contracts:1,side:"long",
  coverageStartTs:candles[0].ts,coverageEndTs:candles.at(-1).ts+BAR_MS};
 if(!Number.isSafeInteger(now)||now<=0||candles.at(-1).ts>now||now-(candles.at(-1).ts+BAR_MS)>BAR_MS*3)
  fail("HISTORICAL_CANDLE_DATA_STALE");
 const split=Math.floor(candles.length*trainFraction);
 const ind=indicators(candles);
 const config={instrumentId,roundTripFeeRate,roundTripSlippageRate,stopAtr,targetAtr,maxHoldingBars};
 const inSample=runSegment(candles,ind,30,split,config,fundingContext);
 const outOfSample=runSegment(candles,ind,split,candles.length,config,fundingContext);
 const inMetrics=metrics(inSample),outMetrics=metrics(outOfSample);
 const passed=outMetrics.tradeCount>=minOutOfSampleTrades&&outMetrics.expectancyPct>0&&
  outMetrics.profitFactor>=minProfitFactor&&outMetrics.maxDrawdownPct<=maxOutOfSampleDrawdownPct;
 return Object.freeze({mode:"demo",source:"OKX_PUBLIC_CLOSED_CANDLE_BACKTEST",
  readOnly:true,ordersSubmitted:false,eligibleForDemoProposal:passed,
  strategy:"EMA_CROSS_LONG_V1",bar:"5m",instrumentId,candleCount:candles.length,
  trainFraction,splitTimestamp:candles[split].ts,
  assumptions:Object.freeze({entry:"NEXT_CANDLE_OPEN",stopAtr,targetAtr,maxHoldingBars,
   roundTripFeeRate,roundTripSlippageRate,sameCandleBarrierOrder:"STOP_FIRST",
   fundingSource:"OKX_REALIZED_RATE_AND_HISTORICAL_MARK_PRICE",fundingContracts:1,
   fundingContractValue:contractSpec.ctVal,fundingSettlementPrice:"MARK_PRICE_1H_CANDLE_OPEN_AT_FUNDING_TIME",fundingPricePrecision:"1H_MARK_CANDLE_OPEN_PROXY"}),
  inSample:Object.freeze({metrics:inMetrics,trades:Object.freeze(inSample)}),
  outOfSample:Object.freeze({metrics:outMetrics,trades:Object.freeze(outOfSample)}),
  gate:Object.freeze({minOutOfSampleTrades,minProfitFactor,maxOutOfSampleDrawdownPct,
   passed,reason:passed?"OUT_OF_SAMPLE_GATE_PASSED":"OUT_OF_SAMPLE_GATE_NOT_PASSED",
   fundingPaidUsdt:outOfSample.reduce((sum,t)=>sum+t.fundingPaidUsdt,0),
   fundingReceivedUsdt:outOfSample.reduce((sum,t)=>sum+t.fundingReceivedUsdt,0)})});
}
