const ALLOWED=new Set(["BTC-USDT-SWAP","ETH-USDT-SWAP"]);
function fail(code){throw new Error(code);}
let requestQueue=Promise.resolve();
let lastRequestStartedAt=0;
async function pacedRequest(operation,minIntervalMs){
 let release;
 const previous=requestQueue;
 requestQueue=new Promise(resolve=>{release=resolve;});
 await previous;
 try{
  const wait=Math.max(0,lastRequestStartedAt+minIntervalMs-Date.now());
  if(wait>0)await new Promise(resolve=>setTimeout(resolve,wait));
  lastRequestStartedAt=Date.now();
  return await operation();
 }finally{release();}
}
function trusted(page,instId){
 return page?.code==="0"&&page.source==="OKX_PUBLIC_REST"&&page.authenticated===false&&
  page.instrumentId===instId&&page.bar==="5m"&&Array.isArray(page.data);
}

/** Bounded, read-only pagination for 5m backtest candles. */
export async function loadOkxDemoHistoryCandles({
 mode,publicClient,instrumentId,clock=()=>Date.now(),pageSize=300,historyPageSize=100,maxPages=30,minCandles=500,minRequestIntervalMs=150
}={}){
 if(mode!=="demo")fail("DEMO_MODE_REQUIRED");
 if(!ALLOWED.has(instrumentId)||!publicClient||
  !["getCandles","getHistoryCandles"].every(k=>typeof publicClient[k]==="function")||
  typeof clock!=="function"||!Number.isSafeInteger(pageSize)||pageSize<30||pageSize>300||
  !Number.isSafeInteger(historyPageSize)||historyPageSize<30||historyPageSize>100||
  !Number.isSafeInteger(maxPages)||maxPages<1||maxPages>40||
  !Number.isSafeInteger(minCandles)||minCandles<500||minCandles>pageSize*maxPages||
  !Number.isSafeInteger(minRequestIntervalMs)||minRequestIntervalMs<0||minRequestIntervalMs>2000)
  fail("INVALID_HISTORY_CANDLE_LOADER");
 const first=await pacedRequest(()=>publicClient.getCandles(instrumentId,"5m",pageSize),minRequestIntervalMs);
 if(!trusted(first,instrumentId))fail("UNTRUSTED_LATEST_CANDLE_PAGE");
 const merged=new Map();
 function add(page){
  if(!trusted(page,instrumentId)||page.data.length>pageSize)fail("UNTRUSTED_HISTORY_CANDLE_PAGE");
  let added=0;
  for(const row of page.data){
   if(!Array.isArray(row)||row.length<9||typeof row[0]!=="string"||!/^\d{13}$/.test(row[0]))fail("HISTORY_CANDLE_ROW_INVALID");
   if(String(row[8])!=="1")continue;
   if(!merged.has(row[0])){merged.set(row[0],Object.freeze([...row]));added++;}
  }
  return added;
 }
 add(first);
 let oldest=[...merged.keys()].sort()[0],pages=1;
 while(pages<maxPages&&merged.size<minCandles){
  const page=await pacedRequest(()=>publicClient.getHistoryCandles(instrumentId,"5m",historyPageSize,oldest),minRequestIntervalMs);
  pages++;
  if(!trusted(page,instrumentId))fail("UNTRUSTED_HISTORY_CANDLE_PAGE");
  const added=add(page);
  const timestamps=[...merged.keys()].sort();
  const nextOldest=timestamps[0];
  if(!added||nextOldest===oldest||page.data.length<historyPageSize)break;
  oldest=nextOldest;
 }
 const rows=[...merged.entries()].sort((a,b)=>Number(a[0])-Number(b[0])).map(([,row])=>row);
 if(rows.length<minCandles)fail("INSUFFICIENT_HISTORY_FOR_BACKTEST");
 const now=clock(),last=Number(rows.at(-1)[0]);
 if(!Number.isSafeInteger(now)||now<=0||last>now||now-(last+300000)>900000)fail("HISTORY_CANDLE_PAGE_STALE");
 return Object.freeze({code:"0",source:"OKX_PUBLIC_REST",authenticated:false,
  instrumentId,bar:"5m",pagesFetched:pages,data:Object.freeze(rows)});
}
