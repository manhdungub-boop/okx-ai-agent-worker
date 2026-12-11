const ALLOWED=new Set(["BTC-USDT-SWAP","ETH-USDT-SWAP"]);
function fail(c){throw new Error(c);}
function positive(v){if(typeof v!=="number"||!Number.isFinite(v)||v<=0)fail("OKX_LIVE_RISK_STATE_INVALID");return v;}
function decimal(v){if((typeof v!=="string"&&typeof v!=="number")||(typeof v==="string"&&!v.trim()))fail("OKX_LIVE_RISK_STATE_INVALID");const n=Number(v);if(!Number.isFinite(n))fail("OKX_LIVE_RISK_STATE_INVALID");return n;}
export function buildOkxLiveFuturesRiskState({mode,balance,positions,accountConfig,instruments,marketSnapshots,now=Date.now(),maxMarketDataAgeMs=30000,maxLeverage=2,maxMarkPriceDivergencePct=0.005}={}){
 if(mode!=="live")fail("LIVE_MODE_REQUIRED");
 const trusted=x=>x&&x.mode==="live"&&x.readOnly===true&&x.source==="OKX_LIVE_PRIVATE_READ"&&Array.isArray(x.data);
 if(!trusted(balance)||balance.data.length!==1||!Array.isArray(balance.data[0].details))fail("UNTRUSTED_BALANCE_SNAPSHOT");
 if(!trusted(positions))fail("UNTRUSTED_POSITIONS_SNAPSHOT");
 if(!trusted(accountConfig)||accountConfig.data.length!==1)fail("UNTRUSTED_ACCOUNT_CONFIG");
 if(!Number.isFinite(now)||!Number.isFinite(maxMarketDataAgeMs)||maxMarketDataAgeMs<0||!Number.isFinite(maxLeverage)||maxLeverage<1||!Number.isFinite(maxMarkPriceDivergencePct)||maxMarkPriceDivergencePct<0)fail("INVALID_RECONCILIATION_CONFIGURATION");
 const config=accountConfig.data[0];if(config.acctLv!=="2"||!["long_short_mode","net_mode"].includes(config.posMode))fail("OKX_ACCOUNT_MODE_NOT_SUPPORTED");
 const usdt=balance.data[0].details.filter(r=>r&&r.ccy==="USDT");if(usdt.length!==1)fail("USDT_EQUITY_MISSING_OR_AMBIGUOUS");const equityUsdt=positive(decimal(usdt[0].eq));
 if(!instruments||typeof instruments!=="object"||!marketSnapshots||typeof marketSnapshots!=="object")fail("MARKET_CONTEXT_REQUIRED");
 const openPositionByInstrument=new Map(),positionRisk=[],seen=new Set();
 for(const row of positions.data){
  if(!row||row.instType!=="SWAP"||!ALLOWED.has(row.instId))fail("UNSUPPORTED_OPEN_POSITION");
  const raw=decimal(row.pos);if(raw===0)continue;
  if(config.posMode==="net_mode"&&row.posSide!=="net")fail("POSITION_MODE_MISMATCH");
  if(config.posMode==="long_short_mode"&&row.posSide!=="long"&&row.posSide!=="short")fail("POSITION_MODE_MISMATCH");
  // Hedge mode legitimately returns one row per side for the same instrument.
  // Reject duplicate rows for the same side, but preserve distinct long/short exposure.
  const positionKey=config.posMode==="long_short_mode"?row.instId+":"+row.posSide:row.instId;
  if(seen.has(positionKey))fail("DUPLICATE_POSITION_RECORD");seen.add(positionKey);
  if(row.ccy!=="USDT")fail("POSITION_MARGIN_CURRENCY_NOT_USDT");
  if(row.mgnMode!=="isolated")fail("CROSS_MARGIN_POSITION_BLOCKED");
  const side=row.posSide==="net"?(raw>0?"long":"short"):row.posSide;if(!["long","short"].includes(side)||(row.posSide!=="net"&&raw<=0))fail("POSITION_SIDE_INVALID");
  const contracts=Math.abs(raw),leverage=positive(decimal(row.lever));if(leverage>maxLeverage)fail("POSITION_LEVERAGE_LIMIT");
  const marginUsdt=positive(decimal(row.margin)),liquidationPrice=positive(decimal(row.liqPx)),entryPrice=positive(decimal(row.avgPx)),positionMarkPrice=positive(decimal(row.markPx));
  const instrument=instruments[row.instId];if(!instrument||instrument.instrumentId!==row.instId||instrument.contractType!=="linear"||instrument.settlementCurrency!=="USDT")fail("INSTRUMENT_METADATA_UNTRUSTED");
  const contractValue=positive(instrument.contractValue),snapshot=marketSnapshots[row.instId];if(!snapshot||snapshot.instrumentId!==row.instId)fail("MARKET_SNAPSHOT_MISSING");
  const markPrice=positive(snapshot.markPrice);if(!Number.isFinite(snapshot.marketDataTimestamp)||snapshot.marketDataTimestamp>now||now-snapshot.marketDataTimestamp>maxMarketDataAgeMs)fail("MARKET_SNAPSHOT_STALE");
  if(Math.abs(positionMarkPrice-markPrice)/markPrice>maxMarkPriceDivergencePct)fail("POSITION_MARK_PRICE_DIVERGENCE");
  const notionalUsdt=contracts*contractValue*markPrice;if(!Number.isFinite(notionalUsdt)||notionalUsdt<=0)fail("POSITION_NOTIONAL_INVALID");
  const aggregate=openPositionByInstrument.get(row.instId);
  if(aggregate){aggregate.notionalUsdt+=notionalUsdt;aggregate.marginUsdt+=marginUsdt;}
  else openPositionByInstrument.set(row.instId,{instrumentId:row.instId,notionalUsdt,marginUsdt});
  positionRisk.push(Object.freeze({instrumentId:row.instId,side,contracts,entryPrice,markPrice,liquidationPrice,leverage,marginMode:"isolated",source:"OKX_LIVE_PRIVATE_READ"}));
 }
 const openPositions=[...openPositionByInstrument.values()];
 const totalExposureUsdt=openPositions.reduce((s,p)=>s+p.notionalUsdt,0),usedMarginUsdt=openPositions.reduce((s,p)=>s+p.marginUsdt,0);
 if(!Number.isFinite(totalExposureUsdt)||!Number.isFinite(usedMarginUsdt))fail("POSITION_TOTALS_INVALID");
 return Object.freeze({mode:"live",source:"OKX_LIVE_RECONCILIATION",readOnly:true,equityUsdt,openPositions:Object.freeze(openPositions.map(p=>Object.freeze(p))),openOrders:Object.freeze([]),positionRisk:Object.freeze(positionRisk),totalExposureUsdt,usedMarginUsdt,accountMode:"futures",positionMode:config.posMode,reconciledAt:now});
}
