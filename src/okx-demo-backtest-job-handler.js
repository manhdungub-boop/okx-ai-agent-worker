const HEADERS=Object.freeze({"content-type":"application/json; charset=utf-8",
 "cache-control":"no-store, max-age=0","pragma":"no-cache","x-content-type-options":"nosniff","vary":"cookie"});
const INSTRUMENTS=new Set(["BTC-USDT-SWAP","ETH-USDT-SWAP"]);
function fail(code){throw new Error(code);}
function json(body,status=200){return new Response(JSON.stringify(body),{status,headers:HEADERS});}
function validJobId(value){return typeof value==="string"&&/^[0-9a-f-]{36}$/i.test(value);}
function sameOrigin(request,url){
 const origin=request.headers.get("origin");
 const fetchSite=request.headers.get("sec-fetch-site");
 return origin===url.origin&&(fetchSite===null||fetchSite==="same-origin");
}
function reviewerAllowed(value){return Boolean(value&&typeof value.subject==="string"&&value.subject.trim()&&
 Array.isArray(value.roles)&&value.roles.includes("reviewer"));}
async function reviewerOwnerKey(reviewer,cryptoProvider){
 if(!cryptoProvider?.subtle||typeof cryptoProvider.subtle.digest!=="function")fail("SECURE_HASH_UNAVAILABLE");
 const digest=await cryptoProvider.subtle.digest("SHA-256",new TextEncoder().encode(reviewer.subject));
 return [...new Uint8Array(digest)].map(value=>value.toString(16).padStart(2,"0")).join("");
}

/** Authenticated, same-origin control surface for read-only Preview backtest jobs. */
export function createOkxDemoBacktestJobHandler({authenticateRequest,ledgerBinding,cryptoProvider=globalThis.crypto,
 clock=()=>Date.now(),enabled=false}={}){
 if(typeof authenticateRequest!=="function"||typeof clock!=="function")fail("BACKTEST_JOB_HANDLER_CONFIGURATION_REQUIRED");
 return async request=>{
  const url=new URL(request.url);
  const start=request.method==="POST"&&url.pathname==="/api/demo/strategy/backtest/jobs";
  const status=request.method==="GET"&&/^\/api\/demo\/strategy\/backtest\/jobs\/[0-9a-f-]{36}$/i.test(url.pathname);
  const cancel=request.method==="POST"&&/^\/api\/demo\/strategy\/backtest\/jobs\/[0-9a-f-]{36}\/cancel$/i.test(url.pathname);
  if(!start&&!status&&!cancel)return null;
  if(!enabled)return json({error:"BACKTEST_JOBS_DISABLED"},404);
  const reviewer=await authenticateRequest(request);
  if(!reviewerAllowed(reviewer))return json({error:"REVIEWER_AUTHENTICATION_REQUIRED"},401);
  if((start||cancel)&&!sameOrigin(request,url))return json({error:"BACKTEST_JOB_CSRF_REJECTED"},403);
  if(!ledgerBinding||typeof ledgerBinding.idFromName!=="function"||typeof ledgerBinding.get!=="function")
   return json({error:"BACKTEST_JOB_LEDGER_UNAVAILABLE"},503);
  const stub=ledgerBinding.get(ledgerBinding.idFromName("okx-demo-backtest-jobs-v1"));
  const ownerSubject=await reviewerOwnerKey(reviewer,cryptoProvider);
  if(!stub)return json({error:"BACKTEST_JOB_LEDGER_UNAVAILABLE"},503);
  try{
   if(start){
    if(request.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")
     return json({error:"BACKTEST_JOB_REQUEST_INVALID"},415);
    const length=Number(request.headers.get("content-length")??0);
    if(length>1024)return json({error:"BACKTEST_JOB_REQUEST_TOO_LARGE"},413);
    const raw=await request.text();
    if(raw.length>1024)return json({error:"BACKTEST_JOB_REQUEST_TOO_LARGE"},413);
    let body;try{body=JSON.parse(raw);}catch{return json({error:"BACKTEST_JOB_REQUEST_INVALID"},400);}
    if(!body||typeof body!=="object"||Array.isArray(body)||Object.keys(body).some(key=>key!=="instrumentId")||
       !INSTRUMENTS.has(body.instrumentId))return json({error:"BACKTEST_JOB_REQUEST_INVALID"},400);
    const jobId=cryptoProvider?.randomUUID?.();
    if(!validJobId(jobId))return json({error:"SECURE_RANDOM_UNAVAILABLE"},503);
    const job=await stub.startJob({jobId,ownerSubject,instrumentId:body.instrumentId,now:clock()});
    return json({status:"ACCEPTED",mode:"demo",readOnly:true,ordersSubmitted:false,job});
   }
   const parts=url.pathname.split("/");
   const jobId=parts[parts.length-(cancel?2:1)];
   if(!validJobId(jobId))return json({error:"BACKTEST_JOB_NOT_FOUND"},404);
   const job=cancel
    ?await stub.cancelJob({jobId,ownerSubject,now:clock()})
    :await stub.getJob({jobId,ownerSubject,now:clock()});
   if(!job)return json({error:"BACKTEST_JOB_NOT_FOUND"},404);
   return json({mode:"demo",readOnly:true,ordersSubmitted:false,job});
  }catch(error){
   const code=typeof error?.message==="string"?error.message:"BACKTEST_JOB_UNAVAILABLE";
   if(code==="BACKTEST_JOB_ALREADY_RUNNING")return json({error:code},409);
   if(code==="BACKTEST_JOB_COOLDOWN_ACTIVE"||code==="BACKTEST_JOB_RATE_LIMITED")return json({error:code},429);
   if(code==="BACKTEST_JOB_INPUT_INVALID")return json({error:code},400);
   return json({error:"BACKTEST_JOB_UNAVAILABLE"},503);
  }
 };
}
