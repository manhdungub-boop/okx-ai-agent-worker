const JSON_HEADERS = Object.freeze({
  "content-type":"application/json; charset=utf-8",
  "cache-control":"no-store, max-age=0",
  "x-content-type-options":"nosniff",
  "referrer-policy":"no-referrer"
});
const MAX_BODY_BYTES=8192;
const ID=/^[A-Za-z0-9_-]{1,128}$/;
const FINGERPRINT=/^[a-f0-9]{64}$/;
const PROPOSAL_KEYS=new Set([
  "instrumentId","direction","contracts","entryPrice","stopLossPrice",
  "takeProfitPrice","liquidationPrice","leverage","marginMode","orderType"
]);
function json(status,payload){
  return new Response(JSON.stringify(payload),{status,headers:JSON_HEADERS});
}
function fail(code){throw new Error(code);}
async function readJson(request){
  const type=request.headers.get("content-type")||"";
  if(!/^application\/json(?:\s*;|$)/i.test(type)) fail("JSON_CONTENT_TYPE_REQUIRED");
  const length=request.headers.get("content-length");
  if(length!==null&&(!/^\d+$/.test(length)||Number(length)>MAX_BODY_BYTES)) fail("REQUEST_BODY_TOO_LARGE");
  const bytes=new Uint8Array(await request.arrayBuffer());
  if(bytes.byteLength>MAX_BODY_BYTES) fail("REQUEST_BODY_TOO_LARGE");
  let value;
  try{value=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));}
  catch{fail("REQUEST_JSON_INVALID");}
  if(!value||typeof value!=="object"||Array.isArray(value)) fail("REQUEST_JSON_OBJECT_REQUIRED");
  return value;
}
function exactKeys(value,allowed){
  return Object.keys(value).every(key=>allowed.has(key));
}
function safeIntent(intent){
  if(!intent)return null;
  return Object.freeze({
    intentId:intent.intent_id,state:intent.state,fingerprint:intent.fingerprint,
    proposal:intent.proposal,createdAt:intent.created_at,expiresAt:intent.expires_at,
    reviewer:intent.reviewer,approvedAt:intent.approved_at,rejectedAt:intent.rejected_at,
    exchangeOrderId:intent.exchange_order_id,filledSize:intent.filled_size,
    reservedNotionalUsdt:intent.reserved_notional_usdt,
    protectionStatus:intent.protection_status,lastReconciledAt:intent.last_reconciled_at
  });
}

/**
 * Same-origin, Google-OIDC-protected Preview API. This factory is inert
 * until the Preview Worker enables both execution feature flags.
 * It intentionally exposes no Live, cancel, amend, transfer, or withdrawal route.
 */
export function createOkxDemoExecutionHttpHandler({
  enabled=false,coordinator,ledger,authenticateRequest,cancellationClient
}={}){
  if(typeof enabled!=="boolean"||!coordinator||
    !["propose","approve","reject","submitApproved","reconcile"].every(k=>typeof coordinator[k]==="function")||
    !ledger||typeof ledger.getIntent!=="function"||typeof ledger.getEvents!=="function"||
    typeof authenticateRequest!=="function") fail("INVALID_DEMO_EXECUTION_HTTP_HANDLER");

  return async function handle(request){
    if(enabled!==true) return json(404,{error:"NOT_FOUND"});
    if(!(request instanceof Request)) return json(400,{error:"REQUEST_REQUIRED"});
    const url=new URL(request.url);
    if(url.pathname==="/api/demo/execution/health"&&request.method==="GET"){
      let principal;
      try{principal=await authenticateRequest(request);}catch{return json(401,{error:"AUTHENTICATION_REQUIRED"});}
      return principal?json(200,{mode:"demo",enabled:true,writeScope:"single-approved-swap-limit"}):json(401,{error:"AUTHENTICATION_REQUIRED"});
    }
    if(!url.pathname.startsWith("/api/demo/execution/")) return json(404,{error:"NOT_FOUND"});
    if(!["GET","POST"].includes(request.method)) return json(405,{error:"METHOD_NOT_ALLOWED"});
    if(request.method==="POST"&&request.headers.get("Origin")!==url.origin) return json(403,{error:"SAME_ORIGIN_REQUIRED"});

    let principal;
    try{principal=await authenticateRequest(request);}catch{return json(401,{error:"AUTHENTICATION_REQUIRED"});}
    if(!principal||typeof principal.subject!=="string"||!principal.subject.trim()) {
      return json(401,{error:"AUTHENTICATION_REQUIRED"});
    }

    try{
      if(request.method==="POST"&&url.pathname==="/api/demo/execution/proposals"){
        const body=await readJson(request);
        if(!exactKeys(body,new Set(["proposal"]))||!body.proposal||
          typeof body.proposal!=="object"||Array.isArray(body.proposal)||
          !exactKeys(body.proposal,PROPOSAL_KEYS)) return json(400,{error:"PROPOSAL_FIELDS_INVALID"});
        const result=await coordinator.propose({proposal:body.proposal});
        return json(result?.created===true?201:422,result);
      }

      const intentMatch=url.pathname.match(/^\/api\/demo\/execution\/intents\/([A-Za-z0-9_-]{1,128})(?:\/(approve|reject|submit|reconcile|cancel))?$/);
      if(!intentMatch) return json(404,{error:"NOT_FOUND"});
      const intentId=intentMatch[1],action=intentMatch[2]||null;

      if(request.method==="GET"&&!action){
        const intent=await ledger.getIntent(intentId);
        if(!intent) return json(404,{error:"INTENT_NOT_FOUND"});
        const events=await ledger.getEvents(intentId);
        return json(200,{intent:safeIntent(intent),events});
      }
      if(request.method!=="POST"||!action) return json(405,{error:"METHOD_NOT_ALLOWED"});
      const body=await readJson(request);

      if(action==="approve"||action==="reject"){
        if(!exactKeys(body,new Set(["fingerprint","confirmationPhrase"]))||
          !FINGERPRINT.test(body.fingerprint||"")||
          typeof body.confirmationPhrase!=="string"||
          body.confirmationPhrase!==(action==="approve"?"APPROVE ":"REJECT ")+intentId) {
          return json(400,{error:"HUMAN_CONFIRMATION_INVALID"});
        }
        const input={request,intentId,fingerprint:body.fingerprint,confirmationPhrase:body.confirmationPhrase};
        const result=action==="approve"?await coordinator.approve(input):await coordinator.reject(input);
        const ok=action==="approve"?result?.approved===true:result?.rejected===true;
        return json(ok?200:409,result);
      }
      if(action==="submit"){
        if(!exactKeys(body,new Set(["fingerprint"]))||!FINGERPRINT.test(body.fingerprint||"")) {
          return json(400,{error:"SUBMISSION_FINGERPRINT_INVALID"});
        }
        const result=await coordinator.submitApproved({intentId,fingerprint:body.fingerprint});
        return json(result?.submitted===true?202:409,result);
      }
      if(action==="reconcile"){
        if(Object.keys(body).length!==0) return json(400,{error:"RECONCILIATION_BODY_MUST_BE_EMPTY"});
        const result=await coordinator.reconcile(intentId);
        return json(200,result);
      }
      if(action==="cancel"){
        if(!cancellationClient||typeof cancellationClient.cancelUnfilledIntent!=="function") {
          return json(404,{error:"NOT_FOUND"});
        }
        if(!exactKeys(body,new Set(["fingerprint"]))||!FINGERPRINT.test(body.fingerprint||"")) {
          return json(400,{error:"CANCELLATION_FINGERPRINT_INVALID"});
        }
        const result=await cancellationClient.cancelUnfilledIntent({intentId,fingerprint:body.fingerprint});
        return json(result?.cancelled===true?200:202,result);
      }
      return json(404,{error:"NOT_FOUND"});
    }catch(error){
      const code=typeof error?.message==="string"&&/^[A-Z0-9_]{1,96}$/.test(error.message)
        ?error.message:"DEMO_EXECUTION_REQUEST_FAILED";
      const clientError=new Set([
        "JSON_CONTENT_TYPE_REQUIRED","REQUEST_BODY_TOO_LARGE","REQUEST_JSON_INVALID",
        "REQUEST_JSON_OBJECT_REQUIRED","INVALID_PROPOSAL","PROPOSAL_FIELDS_INVALID",
        "HUMAN_CONFIRMATION_INVALID","SUBMISSION_FINGERPRINT_INVALID","CANCELLATION_FINGERPRINT_INVALID",
        "RECONCILIATION_BODY_MUST_BE_EMPTY"
      ]).has(code);
      return json(clientError?400:409,{error:code});
    }
  };
}
