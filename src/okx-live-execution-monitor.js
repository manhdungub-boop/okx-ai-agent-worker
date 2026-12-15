function fail(code){throw new Error(code);}

/**
 * Bounded, read-only Live reconciliation batch.
 * The monitor requires the isolated Live runtime to be assembled with all
 * exchange order writes disabled. The reconciler itself only performs private
 * reads and ledger reconciliation; this module exposes no order-write path.
 */
export async function runOkxLiveExecutionMonitor({
  mode,runtime,clock=()=>Date.now(),batchSize=5,submissionTimeoutMs=15000
}={}){
 if(mode!=="live")fail("LIVE_MODE_REQUIRED");
 if(!runtime||runtime.mode!=="live"||runtime.writeEnabled!==false||
    !runtime.ledger||typeof runtime.ledger.listReconciliationCandidates!=="function"||
    !runtime.reconciler||runtime.reconciler.mode!=="live"||runtime.reconciler.readOnly!==true||
    typeof runtime.reconciler.reconcileIntent!=="function"||
    typeof clock!=="function"||!Number.isSafeInteger(batchSize)||batchSize<1||batchSize>10||
    !Number.isSafeInteger(submissionTimeoutMs)||submissionTimeoutMs<1000||submissionTimeoutMs>60000){
  fail("INVALID_LIVE_EXECUTION_MONITOR");
 }
 const now=clock();
 if(!Number.isSafeInteger(now)||now<=0)fail("INVALID_MONITOR_CLOCK");
 const candidates=await runtime.ledger.listReconciliationCandidates({
  now,limit:batchSize,submissionTimeoutMs
 });
 if(!Array.isArray(candidates)||candidates.length>batchSize)fail("INVALID_DURABLE_RECONCILIATION_BATCH");
 const results=[];
 let firstFailure=null;
 for(const candidate of candidates){
  if(!candidate||typeof candidate.intentId!=="string"||!candidate.intentId.trim()){
   results.push({status:"ATTENTION_REQUIRED",reason:"INVALID_RECONCILIATION_CANDIDATE"});
   continue;
  }
  try{
   results.push(await runtime.reconciler.reconcileIntent(candidate.intentId));
  }catch(error){
   if(firstFailure===null)firstFailure=error;
   results.push({status:"ATTENTION_REQUIRED",intentId:candidate.intentId,reason:"RECONCILIATION_EXCEPTION"});
  }
 }
 if(firstFailure!==null)throw firstFailure;
 const attention=results.some(result=>result?.status==="ATTENTION_REQUIRED");
 return Object.freeze({
  status:attention?"ATTENTION_REQUIRED":results.length?"RECONCILED":"NOT_DUE",
  mode:"live",readOnly:true,exchangeOrderWrites:false,
  checked:results.length,results:Object.freeze(results)
 });
}
