import { collectOkxLiveHistoryPages } from "./okx-live-history-paginator.js";
import { commitOkxLivePnlImportPage, normalizeOkxLiveFill, normalizeOkxLiveFundingBill } from "./okx-live-pnl-normalizer.js";

const INSTRUMENTS = ["BTC-USDT-SWAP", "ETH-USDT-SWAP"];
const SOURCE = "OKX_LIVE_PRIVATE_READ";

function fail(code) { throw new Error(code); }

function streamConfig(kind) {
  if (kind === "fills") return {
    streamPrefix: "okx_live_fills",
    fetchName: "getFillsHistory"
  };
  if (kind === "funding") return {
    streamPrefix: "okx_live_funding",
    fetchName: "getFundingBillsHistory"
  };
  fail("INVALID_IMPORT_STREAM_KIND");
}

/**
 * Runs a bounded, resumable synchronization pass over the four independent
 * Live PnL streams. Each fetched page and its billId cursor are committed
 * together by the SQLite ledger. This function never places or changes orders.
 */
export async function syncOkxLivePnlHistory({
  mode, accountClient, ledger, clock = () => Date.now(),
  limit = 100, maxPagesPerStream = 2
} = {}) {
  if (mode !== "live") fail("LIVE_MODE_REQUIRED");
  if (!accountClient || !ledger ||
      typeof ledger.getImportCheckpoint !== "function" ||
      typeof ledger.commitRealizedPnlImportPage !== "function") {
    fail("IMPORT_DEPENDENCIES_REQUIRED");
  }
  if (typeof clock !== "function") fail("INVALID_IMPORT_CLOCK");
  const committedAt = clock();
  if (!Number.isSafeInteger(committedAt) || committedAt < 0) fail("INVALID_IMPORT_CLOCK");
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) fail("INVALID_HISTORY_LIMIT");
  if (!Number.isSafeInteger(maxPagesPerStream) || maxPagesPerStream < 1 || maxPagesPerStream > 20) {
    fail("INVALID_IMPORT_PAGE_BUDGET");
  }

  const results = [];
  for (const kind of ["fills", "funding"]) {
    const config = streamConfig(kind);
    const fetchPage = accountClient[config.fetchName];
    if (typeof fetchPage !== "function") fail("OKX_LIVE_HISTORY_METHOD_REQUIRED");

    for (const instId of INSTRUMENTS) {
      const streamKey = `${config.streamPrefix}:${instId}`;
      let checkpoint = await ledger.getImportCheckpoint(streamKey);
      if (checkpoint?.complete) {
        if (!checkpoint.baselineHighWaterBillId) {
          if (typeof ledger.backfillImportBaselineHighWater !== "function") fail("IMPORT_BASELINE_BACKFILL_REQUIRED");
          await ledger.backfillImportBaselineHighWater(streamKey,clock());
        }
        results.push({ streamKey, skipped: true, reason: "ALREADY_COMPLETE" });
        continue;
      }

      let pagesThisRun = 0;
      let appendedThisRun = 0;
      let duplicatesThisRun = 0;
      while (pagesThisRun < maxPagesPerStream) {
        checkpoint = await ledger.getImportCheckpoint(streamKey);
        if (checkpoint?.complete) break;
        const after = checkpoint?.cursorBillId ?? undefined;
        let taggedPage;
        const pageResult = await collectOkxLiveHistoryPages({
          instId, after, limit, maxPages: 1,
          fetchPage: async args => {
            taggedPage = await fetchPage(args);
            if (!taggedPage || taggedPage.source !== SOURCE ||
                taggedPage.mode !== "live" || taggedPage.readOnly !== true ||
                !Array.isArray(taggedPage.data)) {
              fail("OKX_LIVE_HISTORY_ENVELOPE_INVALID");
            }
            return taggedPage.data;
          }
        });

        const rows = pageResult.records;
        const cursorBillId = pageResult.oldestBillId;
        const complete = pageResult.complete;
        const importRows = kind === "funding"
          ? rows.filter(row => row.subType === "173" || row.subType === "174")
          : rows;
        const pageEnvelope = Object.freeze({
          source: SOURCE, mode: "live", readOnly: true, data: importRows
        });
        const committed = await commitOkxLivePnlImportPage({
          streamKey, page: pageEnvelope, ledger,
          cursorBillId, complete, committedAt: clock(),
          baselineHighWaterBillId: checkpoint?.baselineHighWaterBillId ?? taggedPage.data[0]?.billId
        });
        pagesThisRun += 1;
        appendedThisRun += committed.appended;
        duplicatesThisRun += committed.duplicates;
        if (complete) break;
        if (!pageResult.nextAfter) fail("IMPORT_CURSOR_MISSING");
      }

      const finalCheckpoint = await ledger.getImportCheckpoint(streamKey);
      results.push(Object.freeze({
        streamKey, pagesThisRun, appendedThisRun, duplicatesThisRun,
        complete: finalCheckpoint?.complete === true,
        cursorBillId: finalCheckpoint?.cursorBillId ?? null,
        pagesCommitted: finalCheckpoint?.pagesCommitted ?? 0,
        rowsCommitted: finalCheckpoint?.rowsCommitted ?? 0
      }));
    }
  }

  return Object.freeze({
    mode: "live", readOnly: true, orderExecution: false,
    streams: Object.freeze(results),
    complete: results.every(result => result.skipped || result.complete)
  });
}

function validateIncrementalPage(rows,instId,after,limit){
 if(!Array.isArray(rows)||rows.length>limit)fail("INCREMENTAL_HISTORY_PAGE_INVALID");
 let prior;const seen=new Set();
 for(const row of rows){if(!row||row.instId!==instId||typeof row.billId!=="string"||!/^\d{1,24}$/.test(row.billId))fail("INCREMENTAL_HISTORY_ROW_INVALID");
  const id=BigInt(row.billId);if(seen.has(row.billId)||(prior!==undefined&&id>=prior))fail("INCREMENTAL_HISTORY_ORDER_INVALID");
  if(after!==undefined&&id>=BigInt(after))fail("INCREMENTAL_HISTORY_CURSOR_NOT_ADVANCING");seen.add(row.billId);prior=id;}
}
export async function syncOkxLivePnlHistoryIncremental({mode,accountClient,ledger,clock=()=>Date.now(),limit=100,maxPagesPerStream=2}={}){
 if(mode!=="live")fail("LIVE_MODE_REQUIRED");
 if(!accountClient||!ledger||typeof ledger.beginIncrementalRefresh!=="function"||typeof ledger.getIncrementalRefreshState!=="function"||typeof ledger.commitIncrementalPnlRefreshPage!=="function")fail("INCREMENTAL_IMPORT_DEPENDENCIES_REQUIRED");
 if(typeof clock!=="function"||!Number.isSafeInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(maxPagesPerStream)||maxPagesPerStream<1||maxPagesPerStream>20)fail("INVALID_INCREMENTAL_IMPORT_CONFIGURATION");
 const results=[];
 for(const kind of ["fills","funding"]){const fetchName=kind==="fills"?"getFillsHistory":"getFundingBillsHistory",normalize=kind==="fills"?normalizeOkxLiveFill:normalizeOkxLiveFundingBill;
  if(typeof accountClient[fetchName]!=="function")fail("OKX_LIVE_HISTORY_METHOD_REQUIRED");
  for(const instId of INSTRUMENTS){const streamKey="okx_live_"+kind+":"+instId;await ledger.beginIncrementalRefresh(streamKey,clock());let pagesThisRun=0;
   while(pagesThisRun<maxPagesPerStream){const state=await ledger.getIncrementalRefreshState(streamKey);if(!state||state.status!=="RUNNING")break;
    const after=state.inProgressAfterBillId??undefined,tagged=await accountClient[fetchName]({instId,after,limit});
    if(!tagged||tagged.source!==SOURCE||tagged.mode!=="live"||tagged.readOnly!==true||!Array.isArray(tagged.data))fail("OKX_LIVE_HISTORY_ENVELOPE_INVALID");
    const rows=tagged.data;validateIncrementalPage(rows,instId,after,limit);
    const targetIndex=rows.findIndex(row=>row.billId===state.targetHighWaterBillId),scanned=targetIndex>=0?rows.slice(0,targetIndex+1):rows;
    // A zero baseline means the initial history scan was empty. In that one
    // case only, a short page proves the history boundary and completes the scan.
    const historyExhausted=state.targetHighWaterBillId==="0"&&rows.length<limit;
    const status=targetIndex>=0||historyExhausted?"COMPLETE":rows.length<limit?"HISTORY_GAP":"RUNNING";
    const events=scanned.filter(row=>kind!=="funding"||["173","174"].includes(row.subType)).map(normalize);
    await ledger.commitIncrementalPnlRefreshPage({streamKey,records:scanned,events,cursorBillId:scanned.at(-1)?.billId??null,status,committedAt:clock(),historyExhausted,pageLimit:limit});
    pagesThisRun++;if(status!=="RUNNING")break;
   }
   const state=await ledger.getIncrementalRefreshState(streamKey);if(!state)fail("INCREMENTAL_REFRESH_STATE_MISSING");results.push(Object.freeze({streamKey,status:state.status,pagesThisRun,
    cursorBillId:state.inProgressAfterBillId,lastSuccessfulHighWaterBillId:state.lastSuccessfulHighWaterBillId,pagesCommitted:state.pagesCommitted,rowsCommitted:state.rowsCommitted}));
  }
 }
 return Object.freeze({mode:"live",readOnly:true,orderExecution:false,streams:Object.freeze(results),complete:results.length===4&&results.every(x=>x.status==="COMPLETE")});
}
