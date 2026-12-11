import { createOkxPublicSwapClient } from "./okx-public-swap-client.js";
import { runOkxDemoStrategyBacktest } from "./okx-demo-strategy-backtest.js";

const ALLOWED=new Set(["BTC-USDT-SWAP","ETH-USDT-SWAP"]);
const BAR_MS=300000,HOUR_MS=3600000,WINDOW_MS=89*24*HOUR_MS;
const MAX_ROWS=30000,MAX_PAGES_PER_ALARM=8,MAX_ATTEMPTS=3,JOB_TTL_MS=24*HOUR_MS;
const ACTIVE_JOB_STATUSES=new Set(["QUEUED","RUNNING"]);
const EXPECTED_CTV_CCY=Object.freeze({"BTC-USDT-SWAP":"BTC","ETH-USDT-SWAP":"ETH"});
function fail(code){throw new Error(code);}
function validJobId(value){return typeof value==="string"&&/^[0-9a-f-]{36}$/i.test(value);}
function sqlRows(cursor){if(!cursor||typeof cursor.toArray!=="function")fail("BACKTEST_JOB_SQL_CURSOR_INVALID");return cursor.toArray();}
function safeCode(error){const value=typeof error?.message==="string"?error.message:"";return /^[A-Z0-9_]{3,80}$/.test(value)?value:"BACKTEST_JOB_FAILED";}
function count(sql,table,jobId){return Number(sqlRows(sql.exec("SELECT COUNT(*) AS n FROM "+table+" WHERE job_id = ?",jobId))[0]?.n??0);}

/**
 * Isolated SQLite-backed Preview research job. It only fetches public market
 * history and calculates a read-only backtest; it has no credentials, order
 * client, or execution capability.
 */
export function createOkxDemoBacktestJobLedgerRpcClass(DurableObjectBase,{
 fetchImpl=globalThis.fetch,clock=()=>Date.now(),windowMs=WINDOW_MS,requestTimeoutMs=5000,
  maxPagesPerAlarm=MAX_PAGES_PER_ALARM,maxRows=MAX_ROWS,backtest=runOkxDemoStrategyBacktest
}={}){
 if(typeof DurableObjectBase!=="function"||typeof fetchImpl!=="function"||typeof clock!=="function"||
    !Number.isSafeInteger(windowMs)||windowMs<24*HOUR_MS||windowMs%BAR_MS!==0||
     !Number.isSafeInteger(requestTimeoutMs)||requestTimeoutMs<100||requestTimeoutMs>30000||
     !Number.isSafeInteger(maxPagesPerAlarm)||
    maxPagesPerAlarm<1||maxPagesPerAlarm>8||!Number.isSafeInteger(maxRows)||maxRows<1000||
    typeof backtest!=="function")
  fail("INVALID_BACKTEST_JOB_LEDGER_CONFIGURATION");
 return class OkxDemoBacktestJobLedgerRpc extends DurableObjectBase{
  constructor(ctx,env){
   super(ctx,env);
   const sql=ctx?.storage?.sql;
   if(!sql||typeof sql.exec!=="function"||typeof ctx?.storage?.transactionSync!=="function"||
      typeof ctx?.storage?.setAlarm!=="function"||typeof ctx?.blockConcurrencyWhile!=="function")
    fail("BACKTEST_JOB_SQLITE_STORAGE_REQUIRED");
   this.ctx=ctx;this.sql=sql;this.fetchImpl=fetchImpl;this.clock=clock;
   this.windowMs=windowMs;this.maxPagesPerAlarm=maxPagesPerAlarm;this.maxRows=maxRows;this.backtest=backtest;
   this.ready=ctx.blockConcurrencyWhile(()=>{
    sql.exec("CREATE TABLE IF NOT EXISTS okx_demo_backtest_job_control (id INTEGER PRIMARY KEY CHECK(id=1),last_started_at INTEGER NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS okx_demo_backtest_jobs (job_id TEXT PRIMARY KEY,owner_subject TEXT NOT NULL,instrument_id TEXT NOT NULL,status TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,target_start_ts INTEGER NOT NULL,target_end_ts INTEGER NOT NULL,candle_cursor TEXT,funding_cursor TEXT,mark_cursor TEXT,candle_done INTEGER NOT NULL DEFAULT 0,funding_done INTEGER NOT NULL DEFAULT 0,mark_done INTEGER NOT NULL DEFAULT 0,pages_fetched INTEGER NOT NULL DEFAULT 0,attempts INTEGER NOT NULL DEFAULT 0,contract_spec_json TEXT,result_json TEXT,error_code TEXT)");
    sql.exec("CREATE TABLE IF NOT EXISTS okx_demo_backtest_candles (job_id TEXT NOT NULL,ts INTEGER NOT NULL,row_json TEXT NOT NULL,PRIMARY KEY(job_id,ts))");
    sql.exec("CREATE TABLE IF NOT EXISTS okx_demo_backtest_funding (job_id TEXT NOT NULL,ts INTEGER NOT NULL,row_json TEXT NOT NULL,PRIMARY KEY(job_id,ts))");
    sql.exec("CREATE TABLE IF NOT EXISTS okx_demo_backtest_marks (job_id TEXT NOT NULL,ts INTEGER NOT NULL,row_json TEXT NOT NULL,PRIMARY KEY(job_id,ts))");
    sql.exec("CREATE INDEX IF NOT EXISTS idx_okx_backtest_candles_job_ts ON okx_demo_backtest_candles(job_id,ts)");
    sql.exec("CREATE INDEX IF NOT EXISTS idx_okx_backtest_funding_job_ts ON okx_demo_backtest_funding(job_id,ts)");
    sql.exec("CREATE INDEX IF NOT EXISTS idx_okx_backtest_marks_job_ts ON okx_demo_backtest_marks(job_id,ts)");
   });
  }

  #job(jobId){
   const row=sqlRows(this.sql.exec("SELECT * FROM okx_demo_backtest_jobs WHERE job_id = ?",jobId))[0];
   return row??null;
  }
  #publicJob(row){
   if(!row)return null;
   return Object.freeze({jobId:row.job_id,instrumentId:row.instrument_id,status:row.status,
    createdAt:row.created_at,updatedAt:row.updated_at,expiresAt:row.expires_at,
    targetStartTs:row.target_start_ts,targetEndTs:row.target_end_ts,
    candleCount:count(this.sql,"okx_demo_backtest_candles",row.job_id),
    fundingEventCount:count(this.sql,"okx_demo_backtest_funding",row.job_id),
    markCandleCount:count(this.sql,"okx_demo_backtest_marks",row.job_id),
    pagesFetched:row.pages_fetched,errorCode:row.error_code??null,
    result:row.result_json?JSON.parse(row.result_json):null});
  }

  async startJob({jobId,instrumentId,ownerSubject,now=this.clock()}={}){
   await this.ready;
   if(!validJobId(jobId)||typeof ownerSubject!=="string"||!ownerSubject.trim()||ownerSubject.length>256||
    !ALLOWED.has(instrumentId)||!Number.isSafeInteger(now)||now<=0)
    fail("BACKTEST_JOB_INPUT_INVALID");
   const active=sqlRows(this.sql.exec("SELECT job_id,status,expires_at FROM okx_demo_backtest_jobs WHERE status IN ('QUEUED','RUNNING') AND expires_at > ? LIMIT 1",now))[0];
   if(active)fail("BACKTEST_JOB_ALREADY_RUNNING");
   const recent=sqlRows(this.sql.exec("SELECT created_at FROM okx_demo_backtest_jobs ORDER BY created_at DESC LIMIT 1"))[0];
   if(recent&&now-recent.created_at<JOB_TTL_MS)fail("BACKTEST_JOB_COOLDOWN_ACTIVE");
   const control=sqlRows(this.sql.exec("SELECT last_started_at FROM okx_demo_backtest_job_control WHERE id=1"))[0];
   if(control&&now-control.last_started_at<JOB_TTL_MS)fail("BACKTEST_JOB_RATE_LIMITED");
   this.ctx.storage.transactionSync(()=>{
    for(const table of ["okx_demo_backtest_candles","okx_demo_backtest_funding","okx_demo_backtest_marks"])
     this.sql.exec("DELETE FROM "+table+" WHERE job_id IN (SELECT job_id FROM okx_demo_backtest_jobs WHERE expires_at <= ? OR status IN ('COMPLETED','FAILED','CANCELLED','GATE_NOT_PASSED'))",now);
    this.sql.exec("DELETE FROM okx_demo_backtest_jobs WHERE expires_at <= ? OR status IN ('COMPLETED','FAILED','CANCELLED','GATE_NOT_PASSED')",now);
    this.sql.exec("INSERT INTO okx_demo_backtest_job_control (id,last_started_at) VALUES (1,?) ON CONFLICT(id) DO UPDATE SET last_started_at=excluded.last_started_at",now);
    this.sql.exec("INSERT INTO okx_demo_backtest_jobs (job_id,owner_subject,instrument_id,status,created_at,updated_at,expires_at,target_start_ts,target_end_ts) VALUES (?,?,?,?,?,?,?,?,?)",
     jobId,ownerSubject,instrumentId,"QUEUED",now,now,now+JOB_TTL_MS,Math.floor(now/BAR_MS)*BAR_MS-BAR_MS-this.windowMs+BAR_MS,Math.floor(now/BAR_MS)*BAR_MS-BAR_MS);
   });
   await this.ctx.storage.setAlarm(now+1000);
   return this.#publicJob(this.#job(jobId));
  }

  async getJob({jobId,ownerSubject,now=this.clock()}={}){
   await this.ready;
   if(!validJobId(jobId)||typeof ownerSubject!=="string"||!ownerSubject.trim()||ownerSubject.length>256||
      !Number.isSafeInteger(now)||now<=0)fail("BACKTEST_JOB_INPUT_INVALID");
   const row=sqlRows(this.sql.exec("SELECT * FROM okx_demo_backtest_jobs WHERE job_id=? AND owner_subject=?",jobId,ownerSubject))[0];
   if(!row||row.expires_at<=now)return null;
   return this.#publicJob(row);
  }

  async cancelJob({jobId,ownerSubject,now=this.clock()}={}){
   await this.ready;
   if(!validJobId(jobId)||typeof ownerSubject!=="string"||!ownerSubject.trim()||ownerSubject.length>256||
      !Number.isSafeInteger(now)||now<=0)fail("BACKTEST_JOB_INPUT_INVALID");
   const row=sqlRows(this.sql.exec("SELECT * FROM okx_demo_backtest_jobs WHERE job_id=? AND owner_subject=?",jobId,ownerSubject))[0];
   if(!row)return null;
   if(["QUEUED","RUNNING"].includes(row.status)){
    this.sql.exec("UPDATE okx_demo_backtest_jobs SET status='CANCELLED',updated_at=? WHERE job_id=?",now,jobId);
    const active=sqlRows(this.sql.exec("SELECT job_id FROM okx_demo_backtest_jobs WHERE status IN ('QUEUED','RUNNING') LIMIT 1"))[0];
    if(!active)await this.#scheduleNextExpiryAlarm(now);
   }
   return this.#publicJob(this.#job(jobId));
  }

  async alarm(){
   await this.ready;
   const now=this.clock();
   if(!Number.isSafeInteger(now)||now<=0)return;
   const expired=sqlRows(this.sql.exec("SELECT job_id FROM okx_demo_backtest_jobs WHERE expires_at<=? ORDER BY expires_at",now));
    for(const item of expired)this.#deleteJob(item.job_id);
   let job=sqlRows(this.sql.exec("SELECT * FROM okx_demo_backtest_jobs WHERE status IN ('QUEUED','RUNNING') ORDER BY created_at LIMIT 1"))[0];
   if(!job){await this.#scheduleNextExpiryAlarm(now);return;}
   if(job.expires_at<=now){this.#deleteJob(job.job_id);await this.#scheduleNextExpiryAlarm(now);return;}
   try{
    const client=createOkxPublicSwapClient({fetchImpl:this.fetchImpl,timeoutMs:requestTimeoutMs});
    if(!job.contract_spec_json){
     const spec=await client.getInstrument(job.instrument_id);
      job=this.#job(job.job_id);
      if(!job||!ACTIVE_JOB_STATUSES.has(job.status))return;
      const expectedCtValCcy=EXPECTED_CTV_CCY[job.instrument_id];
      if(spec.ctType!=="linear"||spec.settleCcy!=="USDT"||spec.ctValCcy!==expectedCtValCcy||
         (spec.baseCcy!=null&&spec.baseCcy!==""&&spec.baseCcy!==expectedCtValCcy))
       fail("BACKTEST_CONTRACT_SPEC_UNSUPPORTED");
      this.sql.exec("UPDATE okx_demo_backtest_jobs SET contract_spec_json=?,status='RUNNING',updated_at=? WHERE job_id=? AND status IN ('QUEUED','RUNNING')",
       JSON.stringify(spec),now,job.job_id);
    }else this.sql.exec("UPDATE okx_demo_backtest_jobs SET status='RUNNING',updated_at=? WHERE job_id=? AND status IN ('QUEUED','RUNNING')",now,job.job_id);
    let processed=0;
    while(processed<this.maxPagesPerAlarm){
     job=this.#job(job.job_id);
     if(!job||!["QUEUED","RUNNING"].includes(job.status))return;
     const result=await this.#fetchNextPage(client,job,now);
     if(!result)break;
     processed++;
    }
    job=this.#job(job.job_id);
     if(!job||!ACTIVE_JOB_STATUSES.has(job.status))return;
     if(job.candle_done&&job.funding_done&&job.mark_done){
     const result=this.#runBacktest(job);
     this.sql.exec("UPDATE okx_demo_backtest_jobs SET status='COMPLETED',result_json=?,updated_at=?,error_code=NULL WHERE job_id=? AND status IN ('QUEUED','RUNNING')",
      JSON.stringify(result),now,job.job_id);
     await this.#scheduleNextExpiryAlarm(now);
    }else{
     this.sql.exec("UPDATE okx_demo_backtest_jobs SET updated_at=?,attempts=0 WHERE job_id=? AND status IN ('QUEUED','RUNNING')",now,job.job_id);
     await this.ctx.storage.setAlarm(now+1000);
    }
   }catch(error){
    const code=safeCode(error),latest=this.#job(job.job_id);
     if(!latest||!ACTIVE_JOB_STATUSES.has(latest.status))return;
     const attempts=latest.attempts+1;
    const retryable=code.startsWith("OKX_PUBLIC_NETWORK_")||
      ["OKX_PUBLIC_REQUEST_TIMEOUT","OKX_PUBLIC_HTTP_ERROR","OKX_PUBLIC_API_ERROR","OKX_PUBLIC_BODY_STREAM_REQUIRED"].includes(code);
    if(retryable&&attempts<=MAX_ATTEMPTS){
     this.sql.exec("UPDATE okx_demo_backtest_jobs SET attempts=?,updated_at=?,error_code=? WHERE job_id=? AND status IN ('QUEUED','RUNNING')",
      attempts,now,code,job.job_id);
     await this.ctx.storage.setAlarm(now+Math.min(60000,5000*2**(attempts-1)));
    }else await this.#failJob(job.job_id,code,now);
   }
  }

  async #fetchNextPage(client,job,now){
   const id=job.job_id,instId=job.instrument_id,start=job.target_start_ts,end=job.target_end_ts;
   let kind,limit,cursor,rows,table,doneColumn,cursorColumn,tsOf,keep;
   if(!job.candle_done){
    kind="candles";limit=100;cursor=job.candle_cursor;table="okx_demo_backtest_candles";
    doneColumn="candle_done";cursorColumn="candle_cursor";
    const page=await client.getHistoryCandles(instId,"5m",limit,cursor??undefined);rows=page.data;
    tsOf=row=>Number(row[0]);keep=row=>String(row[8])==="1";
   }else if(!job.funding_done){
    kind="funding";limit=400;cursor=job.funding_cursor;table="okx_demo_backtest_funding";
    doneColumn="funding_done";cursorColumn="funding_cursor";
    const page=await client.getFundingRateHistory(instId,limit,cursor??undefined);rows=page.data;
    tsOf=row=>Number(row.fundingTime);keep=()=>true;
   }else if(!job.mark_done){
    kind="marks";limit=100;cursor=job.mark_cursor;table="okx_demo_backtest_marks";
    doneColumn="mark_done";cursorColumn="mark_cursor";
    const page=await client.getHistoryMarkPriceCandles(instId,"1H",limit,cursor??undefined);rows=page.data;
    tsOf=row=>Number(row[0]);keep=row=>String(row[5])==="1";
   }else return null;
   const latest=this.#job(id);
    if(!latest||!ACTIVE_JOB_STATUSES.has(latest.status))return null;
    if(!Array.isArray(rows)||rows.length===0)fail("BACKTEST_HISTORY_PAGE_EMPTY");
   const timestamps=rows.map(tsOf);
   if(timestamps.some(ts=>!Number.isSafeInteger(ts)||ts<=0))fail("BACKTEST_HISTORY_TIMESTAMP_INVALID");
   if(new Set(timestamps).size!==timestamps.length)fail("BACKTEST_HISTORY_DUPLICATE_TIMESTAMP");
   if(timestamps.some((ts,index)=>index>0&&ts>=timestamps[index-1]))
    fail("BACKTEST_HISTORY_PAGE_ORDER_INVALID");
   const oldest=Math.min(...timestamps);
   if(cursor!==null&&cursor!==undefined&&oldest>=Number(cursor))fail("BACKTEST_HISTORY_CURSOR_NOT_PROGRESSING");
   if(rows.length<limit&&oldest>start)fail("BACKTEST_HISTORY_COVERAGE_INCOMPLETE");
   const done=oldest<=start;
   const insertSql="INSERT OR IGNORE INTO "+table+" (job_id,ts,row_json) VALUES (?,?,?)";
   const storedRows=rows.filter(row=>{
    const ts=tsOf(row);
    return ts>=start-(kind==="funding"?8*HOUR_MS:0)&&ts<=end+(kind==="candles"?0:BAR_MS)&&keep(row);
   });
   const total=count(this.sql,"okx_demo_backtest_candles",id)+count(this.sql,"okx_demo_backtest_funding",id)+count(this.sql,"okx_demo_backtest_marks",id);
   if(total+storedRows.length>this.maxRows)fail("BACKTEST_HISTORY_ROW_LIMIT_EXCEEDED");
   this.ctx.storage.transactionSync(()=>{
    for(const row of storedRows)this.sql.exec(insertSql,id,tsOf(row),JSON.stringify(row));
    this.sql.exec("UPDATE okx_demo_backtest_jobs SET "+cursorColumn+"=?,"+doneColumn+"=?,pages_fetched=pages_fetched+1,updated_at=?,attempts=0 WHERE job_id=? AND status IN ('QUEUED','RUNNING')",
     String(oldest),done?1:0,now,id);
   });
   return Object.freeze({kind,oldest,done,rows:rows.length});
  }

  #runBacktest(job){
   const id=job.job_id,instId=job.instrument_id;
   const candles=sqlRows(this.sql.exec("SELECT row_json FROM okx_demo_backtest_candles WHERE job_id=? ORDER BY ts ASC",id)).map(row=>JSON.parse(row.row_json));
   const funding=sqlRows(this.sql.exec("SELECT row_json FROM okx_demo_backtest_funding WHERE job_id=? ORDER BY ts ASC",id)).map(row=>JSON.parse(row.row_json));
   const marks=sqlRows(this.sql.exec("SELECT row_json FROM okx_demo_backtest_marks WHERE job_id=? ORDER BY ts ASC",id)).map(row=>JSON.parse(row.row_json));
   const expectedCandleCount=Math.floor((job.target_end_ts-job.target_start_ts)/BAR_MS)+1;
    if(candles.length!==expectedCandleCount||candles.length>this.maxRows||
       Number(candles[0]?.[0])!==job.target_start_ts||Number(candles.at(-1)?.[0])!==job.target_end_ts)
     fail("BACKTEST_HISTORY_COVERAGE_INCOMPLETE");
   if(!funding.length||Math.min(...funding.map(row=>Number(row.fundingTime)))>job.target_start_ts||
      Math.max(...funding.map(row=>Number(row.fundingTime)))<job.target_end_ts+BAR_MS-8*HOUR_MS)
    fail("FUNDING_HISTORY_COVERAGE_INCOMPLETE");
   const fundingTimes=funding.map(row=>Number(row.fundingTime)).sort((a,b)=>a-b);
   if(fundingTimes.some((time,index)=>index>0&&time-fundingTimes[index-1]>8*HOUR_MS))
    fail("FUNDING_HISTORY_COVERAGE_INCOMPLETE");
   const markTimes=new Set(marks.map(row=>Number(row[0])));
   for(const row of funding){
    const ts=Number(row.fundingTime);
    if(ts>Number(candles[0][0])&&ts<Number(candles.at(-1)[0])+BAR_MS&&!markTimes.has(ts))fail("FUNDING_MARK_PRICE_COVERAGE_INCOMPLETE");
   }
   const contractSpec=JSON.parse(job.contract_spec_json);
   const payload={code:"0",source:"OKX_PUBLIC_REST",authenticated:false,instrumentId:instId,bar:"5m",data:candles};
   const fundingHistory={code:"0",source:"OKX_PUBLIC_REST",authenticated:false,instrumentId:instId,complete:true,data:funding};
   const markPriceHistory={code:"0",source:"OKX_PUBLIC_REST",authenticated:false,instrumentId:instId,bar:"1H",data:marks};
   const result=this.backtest({mode:"demo",instrumentId:instId,payload,
    fundingHistory,markPriceHistory,contractSpec,clock:()=>job.target_end_ts+BAR_MS});
   return Object.freeze({mode:"demo",readOnly:true,ordersSubmitted:false,instrumentId:instId,
    candleCount:result.candleCount,historyPages:job.pages_fetched,splitTimestamp:result.splitTimestamp,
    assumptions:result.assumptions,inSample:result.inSample.metrics,outOfSample:result.outOfSample.metrics,gate:result.gate});
  }

  async #failJob(jobId,code,now){
   const row=this.#job(jobId);
    if(!row||!ACTIVE_JOB_STATUSES.has(row.status))return null;
    this.sql.exec("UPDATE okx_demo_backtest_jobs SET status='FAILED',error_code=?,updated_at=? WHERE job_id=? AND status IN ('QUEUED','RUNNING')",
    code,now,jobId);
   await this.#scheduleNextExpiryAlarm(now);
   return null;
  }

  async #scheduleNextExpiryAlarm(now){
    const row=sqlRows(this.sql.exec("SELECT MIN(expires_at) AS next_expiry FROM okx_demo_backtest_jobs WHERE expires_at>? AND status IN ('COMPLETED','FAILED','CANCELLED','GATE_NOT_PASSED')",now))[0];
    const nextExpiry=row?.next_expiry;
    if(Number.isSafeInteger(nextExpiry)&&nextExpiry>now)await this.ctx.storage.setAlarm(nextExpiry);
    else await this.ctx.storage.deleteAlarm();
   }

   #deleteJob(jobId){
   this.ctx.storage.transactionSync(()=>{
    for(const table of ["okx_demo_backtest_candles","okx_demo_backtest_funding","okx_demo_backtest_marks"])
     this.sql.exec("DELETE FROM "+table+" WHERE job_id=?",jobId);
    this.sql.exec("DELETE FROM okx_demo_backtest_jobs WHERE job_id=?",jobId);
   });
  }
 };
}
