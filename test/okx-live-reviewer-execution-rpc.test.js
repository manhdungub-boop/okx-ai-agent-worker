import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createOkxLiveReviewerLedgerRpcClass } from "../src/okx-live-reviewer-durable-object.js";

class Base { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }
function contextFixture() {
  const db = new DatabaseSync(":memory:");
  const storage = {
    sql: { exec(query, ...bindings) {
      const statement = db.prepare(query);
      if (/^\s*(SELECT|PRAGMA|WITH)\b/i.test(query)) return { toArray: () => statement.all(...bindings) };
      statement.run(...bindings); return { toArray: () => [] };
    }},
    transactionSync(callback) { db.exec("BEGIN IMMEDIATE"); try { const result=callback(); db.exec("COMMIT"); return result; } catch(error) { db.exec("ROLLBACK"); throw error; } }
  };
  return { db, ctx: { storage, blockConcurrencyWhile(callback) { return Promise.resolve(callback()); } } };
}
const now = 1800000000000;
const sessionSecret = "A".repeat(43);
const internalRpcCapability = "INTERNAL_RPC_CAPABILITY_FOR_TESTS_0123456789ABCDEF";
async function sessionHash(secret) {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode("okx-google-reviewer-session:v1:" + secret));
  return [...new Uint8Array(digest)].map(byte=>byte.toString(16).padStart(2,"0")).join("");
}
function liveProposal() {
  const order = {instId:"BTC-USDT-SWAP",tdMode:"isolated",clOrdId:"live-cl-1",side:"buy",ordType:"limit",px:"20000",sz:"1",attachAlgoOrds:[{attachAlgoClOrdId:"live-algo-1",tpTriggerPx:"22000",tpTriggerPxType:"mark",tpOrdPx:"-1",slTriggerPx:"19000",slTriggerPxType:"mark",slOrdPx:"-1"}]};
  return {mode:"live",product:"SWAP",marginMode:"isolated",orderType:"limit",direction:"long",accountScopeId:"okx-live-execution-preview-v1",instrumentId:"BTC-USDT-SWAP",notionalUsdt:20,leverage:2,contractValue:"0.0001",clientOrderId:"live-cl-1",algoClientOrderId:"live-algo-1",positionMode:"net_mode",posSide:"net",side:"long",sz:"1",px:"20000",tpTriggerPx:"22000",slTriggerPx:"19000",triggerPxType:"mark",orderBodyJson:JSON.stringify(order)};
}
function riskDecision() { return {approved:true,policy:{capitalUsdt:50,maxAggregateExposureUsdt:50,maxConcurrentPositions:3,maxSnapshotAgeMs:10000,dailyLossLimitUsdt:1,weeklyLossLimitUsdt:2.5,maxDrawdownUsdt:2.5,maxLossPerTradeUsdt:0.25},metrics:{marginRequiredUsdt:10,modeledLossUsdt:0.1,modeledLossUnits:"10000000"},snapshot:{observedAt:now,equityUsdt:50,openPositions:[],openOrders:[]}}; }
async function makeReviewer() {
  const {db,ctx}=contextFixture();
  const Ledger=createOkxLiveReviewerLedgerRpcClass(Base,()=>now);
  const instance=new Ledger(ctx,{OKX_LIVE_REVIEWER_SCOPE_ID:"okx-live-reviewer-preview-v1",OKX_LIVE_EXECUTION_SCOPE_ID:"okx-live-execution-preview-v1",GOOGLE_LIVE_REVIEWER_SUBJECTS:"reviewer-subject",OKX_LIVE_INTERNAL_RPC_SECRET:internalRpcCapability});
  await instance.ready;
  await instance.createReviewerSession({sessionHash:await sessionHash(sessionSecret),subject:"reviewer-subject",createdAt:now,now,absoluteExpiresAt:now+3600000,idleExpiresAt:now+1800000},internalRpcCapability);
  return {db,instance};
}

test("Live execution ledger requires a valid Live reviewer session to create and approve an intent", async () => {
  const {db,instance}=await makeReviewer();
  try {
    const created=await instance.createExecutionIntent({sessionSecret, intentId:"live-intent-1", proposal:liveProposal(), riskDecision:riskDecision(), now, expiresAt:now+60000});
    assert.equal(created.state,"AWAITING_APPROVAL");
    assert.match(created.fingerprint,/^[a-f0-9]{64}$/);
    const approved=await instance.approveExecutionIntent({sessionSecret,intentId:"live-intent-1",fingerprint:created.fingerprint,confirmationPhrase:"APPROVE live-intent-1",now});
    assert.equal(approved.approved,true);
    assert.equal(approved.reviewer,"reviewer-subject");
    assert.equal((await instance.getExecutionIntent("live-intent-1",internalRpcCapability)).state,"APPROVED");
  } finally { db.close(); }
});

test("Live execution ledger rejects missing or invalid reviewer session on intent creation and approval", async () => {
  const {db,instance}=await makeReviewer();
  try {
    await assert.rejects(instance.createExecutionIntent({intentId:"x",proposal:liveProposal(),riskDecision:riskDecision(),now,expiresAt:now+60000}),/GOOGLE_REVIEWER_AUTHENTICATION_REQUIRED/);
    await assert.rejects(instance.approveExecutionIntent({intentId:"x",fingerprint:"a".repeat(64),confirmationPhrase:"APPROVE x"}),/GOOGLE_REVIEWER_AUTHENTICATION_REQUIRED/);
  } finally { db.close(); }
});

test("Live execution ledger atomically freezes the scope when submission outcome is UNKNOWN", async () => {
  const {db,instance}=await makeReviewer();
  try {
    const created=await instance.createExecutionIntent({sessionSecret,intentId:"live-intent-unknown",proposal:liveProposal(),riskDecision:riskDecision(),now,expiresAt:now+60000});
    await instance.approveExecutionIntent({sessionSecret,intentId:"live-intent-unknown",fingerprint:created.fingerprint,confirmationPhrase:"APPROVE live-intent-unknown",now});
    const claim=await instance.claimExecutionSubmission({intentId:"live-intent-unknown",fingerprint:created.fingerprint,reconciledState:{observedAt:now+1,equityUsdt:50,openPositions:[],openOrders:[],dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0},policy:riskDecision().policy,now:now+1},internalRpcCapability);
    assert.equal(claim.claimed,true);
    const outcome=await instance.recordExecutionSubmissionOutcome({intentId:"live-intent-unknown",outcome:"UNKNOWN",now:now+2},internalRpcCapability);
    assert.equal(outcome.state,"UNKNOWN");
    assert.equal((await instance.getExecutionFreeze(internalRpcCapability)).frozen,true);
    assert.equal((await instance.getExecutionIntent("live-intent-unknown",internalRpcCapability)).state,"UNKNOWN");
  } finally { db.close(); }
});


test("Live execution RPC remains disabled when the Preview execution scope is not configured", async () => {
  const {db,ctx}=contextFixture();
  try {
    const Ledger=createOkxLiveReviewerLedgerRpcClass(Base,()=>now);
    const instance=new Ledger(ctx,{OKX_LIVE_REVIEWER_SCOPE_ID:"okx-live-reviewer-preview-v1",GOOGLE_LIVE_REVIEWER_SUBJECTS:"reviewer-subject",OKX_LIVE_INTERNAL_RPC_SECRET:internalRpcCapability});
    await instance.ready;
    await assert.rejects(instance.getExecutionFreeze(internalRpcCapability),/LIVE_EXECUTION_LEDGER_NOT_CONFIGURED/);
    assert.equal(typeof instance.resolveReviewerSession,"function");
  } finally { db.close(); }
});


test("Live equity RPCs record USDT baseline/snapshots and keep risk blocked until PnL imports are complete", async () => {
  const {db,instance}=await makeReviewer();
  try {
    await instance.recordExecutionInitialEquityBaseline({baselineId:"live-baseline-1",occurredAt:now,equityUsdt:50,source:"OKX_LIVE_PRIVATE_READ",sourceRef:String(now)},internalRpcCapability);
    await instance.appendExecutionEquitySnapshot({eventId:"live-equity-1",occurredAt:now,equityUsdt:50,source:"okx_live_account_position_risk",sourceRef:String(now)+":"+String(now),details:{currency:"USDT",accountSnapshotTimestamp:now,observedAt:now,accountingField:"balData.USDT.eq",totalEqIgnored:true}},internalRpcCapability);
    assert.equal((await instance.getExecutionInitialEquityBaseline(internalRpcCapability)).equityUsdt,50);
    assert.equal(await instance.getExecutionLatestEquitySnapshotAt(internalRpcCapability),now);
    await assert.rejects(instance.getExecutionRiskMetrics({now,dayStart:now-86400000,weekStart:now-604800000,initialEquityUsdt:50},internalRpcCapability),/STRATEGY_PNL_IMPORT_INCOMPLETE/);
  } finally { db.close(); }
});

test("one-time Live reviewer upgrade invalidates legacy sessions and preserves newly issued sessions", async () => {
  const {db,ctx}=contextFixture();
  try {
    db.exec("CREATE TABLE okx_live_reviewer_sessions (session_hash TEXT PRIMARY KEY,subject TEXT NOT NULL,created_at INTEGER NOT NULL,absolute_expires_at INTEGER NOT NULL,idle_expires_at INTEGER NOT NULL,revoked_at INTEGER)");
    db.prepare("INSERT INTO okx_live_reviewer_sessions (session_hash,subject,created_at,absolute_expires_at,idle_expires_at,revoked_at) VALUES (?,?,?,?,?,NULL)").run("a".repeat(64),"reviewer-subject",now-1000,now+3600000,now+1800000);
    const Ledger=createOkxLiveReviewerLedgerRpcClass(Base,()=>now);
    const env={OKX_LIVE_REVIEWER_SCOPE_ID:"okx-live-reviewer-preview-v1",OKX_LIVE_EXECUTION_SCOPE_ID:"okx-live-execution-preview-v1",GOOGLE_LIVE_REVIEWER_SUBJECTS:"reviewer-subject",OKX_LIVE_INTERNAL_RPC_SECRET:internalRpcCapability};
    const first=new Ledger(ctx,env);
    await first.ready;
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM okx_live_reviewer_sessions").get().count,0);
    const freshHash="b".repeat(64);
    await first.createReviewerSession({sessionHash:freshHash,subject:"reviewer-subject",createdAt:now,now,absoluteExpiresAt:now+3600000,idleExpiresAt:now+1800000},internalRpcCapability);
    const second=new Ledger(ctx,env);
    await second.ready;
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM okx_live_reviewer_sessions").get().count,1);
    assert.equal(db.prepare("SELECT session_hash FROM okx_live_reviewer_sessions").get().session_hash,freshHash);
  } finally { db.close(); }
});

test("Live reviewer sessions inserted by a rolled-back pre-guard Worker remain invalid after redeployment", async () => {
  const {db,ctx}=contextFixture();
  try {
    const Ledger=createOkxLiveReviewerLedgerRpcClass(Base,()=>now);
    const env={OKX_LIVE_REVIEWER_SCOPE_ID:"okx-live-reviewer-preview-v1",OKX_LIVE_EXECUTION_SCOPE_ID:"okx-live-execution-preview-v1",GOOGLE_LIVE_REVIEWER_SUBJECTS:"reviewer-subject",OKX_LIVE_INTERNAL_RPC_SECRET:internalRpcCapability};
    const guarded=new Ledger(ctx,env); await guarded.ready;
    // Simulate the old Worker revision during rollback: it inserts into the legacy column set,
    // leaving issuer_guard_version NULL even though the one-time migration marker already exists.
    db.prepare("INSERT INTO okx_live_reviewer_sessions (session_hash,subject,created_at,absolute_expires_at,idle_expires_at,revoked_at) VALUES (?,?,?,?,?,NULL)").run("c".repeat(64),"reviewer-subject",now,now+3600000,now+1800000);
    const redeployed=new Ledger(ctx,env); await redeployed.ready;
    assert.equal(await redeployed.resolveReviewerSession({sessionHash:"c".repeat(64),now}),null);
  } finally { db.close(); }
});

test("every unreviewed Live execution-ledger RPC rejects missing, wrong, and unconfigured internal capabilities", async () => {
  const {db,instance}=await makeReviewer();
  const guarded = [
    ["claimExecutionSubmission",[{}]],["recordExecutionSubmissionOutcome",[{}]],["recordExecutionReconciliation",[{}]],
    ["freezeExecutionScope",[{}]],["deferExecutionReconciliation",[{}]],["recoverAbandonedExecutionSubmissions",[{}]],
    ["listExecutionReconciliationCandidates",[{}]],["getExecutionIntent",["intent-x"]],["getExecutionEvents",["intent-x"]],
    ["getExecutionReconciliations",["intent-x"]],["getExecutionFreeze",[]],["getExecutionRiskMetrics",[{}]],
    ["getExecutionInitialEquityBaseline",[]],["getExecutionNextReconciliationAt",[]],["recordExecutionInitialEquityBaseline",[{}]],
    ["appendExecutionEquitySnapshot",[{}]],["getExecutionImportCheckpoint",["stream-x"]],["commitExecutionPnlImportPage",[{}]],
    ["backfillExecutionImportBaselineHighWater",["stream-x",now]],["getExecutionImportBaselineBackfillAudit",["stream-x"]],
    ["getExecutionLatestEquitySnapshotAt",[]],["getExecutionStrategyImportStreams",[]],["getExecutionIncrementalRefreshState",["stream-x"]],
    ["beginExecutionIncrementalRefresh",["stream-x",now]],["commitExecutionIncrementalPnlRefreshPage",[{}]]
  ];
  try {
    for (const [name,args] of guarded) {
      await assert.rejects(instance[name](...args),/LIVE_INTERNAL_RPC_UNAUTHORIZED/,name+" must reject missing capability");
      await assert.rejects(instance[name](...args,"wrong-capability"),/LIVE_INTERNAL_RPC_UNAUTHORIZED/,name+" must reject wrong capability");
    }
    assert.deepEqual(await instance.getExecutionFreeze(internalRpcCapability),{frozen:false,reason:null});
    const {db:unconfiguredDb,ctx}=contextFixture();
    try {
      const Ledger=createOkxLiveReviewerLedgerRpcClass(Base,()=>now);
      const unconfigured=new Ledger(ctx,{OKX_LIVE_REVIEWER_SCOPE_ID:"okx-live-reviewer-preview-v1",OKX_LIVE_EXECUTION_SCOPE_ID:"okx-live-execution-preview-v1"});
      await unconfigured.ready;
      await assert.rejects(unconfigured.getExecutionFreeze(internalRpcCapability),/LIVE_INTERNAL_RPC_UNAUTHORIZED/);
    } finally { unconfiguredDb.close(); }
  } finally { db.close(); }
});

test("Live cancellation RPCs require a valid reviewer session", async () => {
  const {db,instance}=await makeReviewer();
  try {
    const unauthenticated = [
      ["claimExecutionCancellation",{intentId:"missing-session"}],
      ["recordExecutionCancellationOutcome",{intentId:"missing-session"}],
      ["recordExecutionCancellationVerification",{intentId:"missing-session"}]
    ];
    for (const [name,input] of unauthenticated) {
      await assert.rejects(instance[name](input),/GOOGLE_REVIEWER_AUTHENTICATION_REQUIRED/,name+" must reject a missing session");
      await assert.rejects(instance[name]({...input,sessionSecret:"B".repeat(43)}),/GOOGLE_REVIEWER_AUTHENTICATION_REQUIRED/,name+" must reject an invalid session");
    }
  } finally { db.close(); }
});

test("operator emergency STOP RPC requires a valid reviewer session and blocks Live intents",async()=>{
 const {db,instance}=await makeReviewer();
 try {
  await assert.rejects(instance.activateExecutionOperatorKillSwitch({reason:"OPERATOR_EMERGENCY_STOP"}),/GOOGLE_REVIEWER_AUTHENTICATION_REQUIRED/);
  const stop=await instance.activateExecutionOperatorKillSwitch({sessionSecret,reason:"OPERATOR_EMERGENCY_STOP",now});
  assert.deepEqual(stop,{active:true,reason:"OPERATOR_EMERGENCY_STOP",actor:"reviewer-subject",activatedAt:now});
  assert.deepEqual(await instance.getExecutionFreeze(internalRpcCapability),{frozen:true,reason:"OPERATOR_EMERGENCY_STOP"});
  await assert.rejects(instance.createExecutionIntent({sessionSecret,intentId:"blocked-by-operator-stop",proposal:liveProposal(),riskDecision:riskDecision(),now,expiresAt:now+60000}),/ACCOUNT_SCOPE_FROZEN/);
 } finally {db.close();}
});
