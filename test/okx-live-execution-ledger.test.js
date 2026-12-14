import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { OkxLiveExecutionLedger, OKX_LIVE_EXECUTION_STATES as S } from "../src/okx-live-execution-ledger.js";
import { createOkxLiveOrderReconciler } from "../src/okx-live-order-reconciler.js";

function fixture() {
  const db = new DatabaseSync(":memory:");
  const storage = {
    sql: { exec(query, ...bindings) {
      const statement = db.prepare(query);
      if (/^\s*(SELECT|PRAGMA|WITH)\b/i.test(query)) return { toArray: () => statement.all(...bindings) };
      statement.run(...bindings);
      return { toArray: () => [] };
    }},
    transactionSync(callback) {
      db.exec("BEGIN IMMEDIATE");
      try { const result = callback(); db.exec("COMMIT"); return result; }
      catch (error) { db.exec("ROLLBACK"); throw error; }
    }
  };
  const cryptoProvider = globalThis.crypto;
  const authority = Object.freeze({ trustedReviewerBoundary: true });
  const cancellationAuthority = Object.freeze({ trustedCancellationBoundary: true });
  const ledger = new OkxLiveExecutionLedger({storage},{scopeId:"live-account-scope-1",cryptoProvider,clock:()=>1800000000000,approvalAuthority:authority,cancellationAuthority});
  return {db,ledger,authority,cancellationAuthority,storage};
}
const now=1800000000000;
const policy={capitalUsdt:50,maxAggregateExposureUsdt:50,maxConcurrentPositions:3,maxSnapshotAgeMs:10000,dailyLossLimitUsdt:1,weeklyLossLimitUsdt:2.5,maxDrawdownUsdt:2.5,maxLossPerTradeUsdt:0.25};
const proposal=(instrumentId="BTC-USDT-SWAP",notionalUsdt=20,clientOrderId="cl-1",algoClientOrderId="algo-1")=>{
 const body={instId:instrumentId,tdMode:"isolated",clOrdId:clientOrderId,side:"buy",ordType:"limit",px:"20000",sz:"1",
  attachAlgoOrds:[{attachAlgoClOrdId:algoClientOrderId,tpTriggerPx:"22000",tpTriggerPxType:"mark",tpOrdPx:"-1",slTriggerPx:"19000",slTriggerPxType:"mark",slOrdPx:"-1"}]};
 return {mode:"live",product:"SWAP",marginMode:"isolated",orderType:"limit",direction:"long",
  accountScopeId:"live-account-scope-1",instrumentId,notionalUsdt,leverage:2,contractValue:"0.0001",clientOrderId,algoClientOrderId,positionMode:"net_mode",posSide:"net",
  side:"long",sz:"1",px:"20000",tpTriggerPx:"22000",slTriggerPx:"19000",triggerPxType:"mark",
  orderBodyJson:JSON.stringify(body)};
};
const risk=()=>({approved:true,policy,metrics:{marginRequiredUsdt:10,modeledLossUsdt:0.1,modeledLossUnits:"10000000"},snapshot:{observedAt:now,equityUsdt:50,openPositions:[],openOrders:[]}});
async function prepared(ledger, values={}) {
  const p=proposal(values.instrumentId,values.notionalUsdt,values.clientOrderId,values.algoClientOrderId);
  const result=await ledger.createIntent({intentId:values.intentId||"intent-1",proposal:p,riskDecision:risk(),now,expiresAt:now+60000});
  return {result,p};
}

test("persists immutable Live intent, approval, and one-time submission claim",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger);
  assert.equal(result.state,S.AWAITING_APPROVAL);
  assert.match(result.fingerprint,/^[a-f0-9]{64}$/);
  assert.equal(ledger.getIntent("intent-1").proposal.instrumentId,"BTC-USDT-SWAP");
  assert.throws(()=>ledger.getIntent("intent-1").proposal.notionalUsdt=999);
  assert.equal(ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer@example.test",authority,now}).approved,true);
  const claim=ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,openPositions:[],openOrders:[],equityUsdt:50},policy,now});
  assert.equal(claim.claimed,true);
  assert.equal(claim.state,S.SUBMITTING);
  assert.throws(()=>ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,openPositions:[],openOrders:[],equityUsdt:50},policy,now}),/INTENT_NOT_APPROVED/);
  assert.deepEqual(ledger.getEvents("intent-1").map(e=>e.event_type),["AWAITING_APPROVAL","APPROVED","SUBMITTING"]);
 } finally {db.close();}
});

test("rechecks approval expiry against the ledger clock after async fingerprinting",async()=>{
 const {db,ledger}=fixture();
 try {
  ledger.clock=()=>now+1000;
  await assert.rejects(()=>ledger.createIntent({
   intentId:"late-intent",proposal:proposal(),riskDecision:risk(),now,expiresAt:now+500
  }),/EXECUTION_INTENT_EXPIRED/);
  assert.equal(ledger.getIntent("late-intent"),null);
 } finally {db.close();}
});

test("reserves aggregate exposure and instrument slots before approval",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  await prepared(ledger,{intentId:"first",notionalUsdt:30,clientOrderId:"cl-a",algoClientOrderId:"algo-a"});
  await assert.rejects(()=>prepared(ledger,{intentId:"second",instrumentId:"ETH-USDT-SWAP",notionalUsdt:25,clientOrderId:"cl-b",algoClientOrderId:"algo-b"}),/AGGREGATE_EXPOSURE_LIMIT/);
  await assert.rejects(()=>prepared(ledger,{intentId:"third",instrumentId:"BTC-USDT-SWAP",notionalUsdt:10,clientOrderId:"cl-c",algoClientOrderId:"algo-c"}),/DUPLICATE_RESERVED_INSTRUMENT/);
 } finally {db.close();}
});

test("submission claim rechecks aggregate positions plus other active reservations atomically",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger,{intentId:"first",notionalUsdt:20,clientOrderId:"cl-a",algoClientOrderId:"algo-a"});
  const other=await prepared(ledger,{intentId:"second",instrumentId:"ETH-USDT-SWAP",notionalUsdt:20,clientOrderId:"cl-b",algoClientOrderId:"algo-b"});
  ledger.approveIntent({intentId:"first",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE first",reviewer:"reviewer",authority,now});
  assert.throws(()=>ledger.claimSubmission({intentId:"first",fingerprint:result.fingerprint,reconciledState:{observedAt:now,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,openPositions:[{instrumentId:"SOL-USDT-SWAP",notionalUsdt:15,marginUsdt:7.5}],openOrders:[],equityUsdt:50},policy:{...policy,maxAggregateExposureUsdt:50},now}),/AGGREGATE_EXPOSURE_LIMIT/);
  assert.equal(ledger.getIntent("first").state,S.APPROVED);
  assert.equal(ledger.getIntent("second").state,S.AWAITING_APPROVAL);
 } finally {db.close();}
});

test("submission claim rejects snapshots older than a committed position reconciliation",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const first=await prepared(ledger,{intentId:"first",instrumentId:"BTC-USDT-SWAP",clientOrderId:"cl-first",algoClientOrderId:"algo-first"});
  const second=await prepared(ledger,{intentId:"second",instrumentId:"ETH-USDT-SWAP",clientOrderId:"cl-second",algoClientOrderId:"algo-second"});
  ledger.approveIntent({intentId:"first",fingerprint:first.result.fingerprint,confirmationPhrase:"APPROVE first",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"first",fingerprint:first.result.fingerprint,reconciledState:{observedAt:now,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,openPositions:[],openOrders:[],equityUsdt:50},policy,now});
  ledger.recordSubmissionOutcome({intentId:"first",outcome:"ACKNOWLEDGED",exchangeOrderId:"exchange-first",now:now+500});
  ledger.recordReconciliation({intentId:"first",now:now+3000,observation:{
   verified:true,state:"FILLED",clOrdId:"cl-first",observedAt:now+2000,
   exchangeOrderUpdatedAt:now+2000,accountSnapshotAt:now+2000,filledSize:"1",
   cumulativeFilledNotionalUsdt:20,remainingOrderNotionalUsdt:0,positionNotionalUsdt:20,
   reconciledFilledNotionalUsdt:20,positionReconciled:true,protectionVerified:true,parentTerminal:true
  }});
  ledger.approveIntent({intentId:"second",fingerprint:second.result.fingerprint,confirmationPhrase:"APPROVE second",reviewer:"reviewer",authority,now:now+3000});
  assert.throws(()=>ledger.claimSubmission({
   intentId:"second",fingerprint:second.result.fingerprint,
   reconciledState:{observedAt:now+1000,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,openPositions:[],openOrders:[],equityUsdt:50},policy,now:now+3000
  }),/RISK_SNAPSHOT_PRECEDES_LEDGER_RECONCILIATION/);
  const fresh=ledger.claimSubmission({
   intentId:"second",fingerprint:second.result.fingerprint,
   reconciledState:{observedAt:now+3000,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,equityUsdt:50,openPositions:[{instrumentId:"BTC-USDT-SWAP",notionalUsdt:20,marginUsdt:10}],openOrders:[]},
   policy,now:now+3000
  });
  assert.equal(fresh.claimed,true);
 } finally {db.close();}
});

test("validates residual contract size for canceled terminal orders",async()=>{
 const invalid=fixture();
 try{
  const {result}=await prepared(invalid.ledger);
  invalid.ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority:invalid.authority,now});
  invalid.ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,openPositions:[],openOrders:[],equityUsdt:50},policy,now});
  invalid.ledger.recordSubmissionOutcome({intentId:"intent-1",outcome:"UNKNOWN",now});
  assert.throws(()=>invalid.ledger.recordReconciliation({intentId:"intent-1",now:now+1000,observation:{
   verified:true,state:"CANCELED",clOrdId:"cl-1",observedAt:now+1000,
   exchangeOrderUpdatedAt:now+1000,accountSnapshotAt:now+1000,filledSize:"0",remainingSize:"1",
   cumulativeFilledNotionalUsdt:0,remainingOrderNotionalUsdt:0,positionNotionalUsdt:0,
   reconciledFilledNotionalUsdt:0,positionReconciled:true,protectionVerified:false,parentTerminal:true
  }}),/RECONCILIATION_SIZE_MISMATCH/);
 }finally{invalid.db.close();}
 const valid=fixture();
 try{
  const {result}=await prepared(valid.ledger);
  valid.ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority:valid.authority,now});
  valid.ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,openPositions:[],openOrders:[],equityUsdt:50},policy,now});
  valid.ledger.recordSubmissionOutcome({intentId:"intent-1",outcome:"UNKNOWN",now});
  const reconciled=valid.ledger.recordReconciliation({intentId:"intent-1",now:now+1000,observation:{
   verified:true,state:"CANCELED",clOrdId:"cl-1",observedAt:now+1000,
   exchangeOrderUpdatedAt:now+1000,accountSnapshotAt:now+1000,filledSize:"0",remainingSize:"0",
   cumulativeFilledNotionalUsdt:0,remainingOrderNotionalUsdt:0,positionNotionalUsdt:0,
   reconciledFilledNotionalUsdt:0,positionReconciled:true,protectionVerified:false,parentTerminal:true
  }});
  assert.equal(reconciled.state,S.CANCELED);
  assert.equal(reconciled.scopeFrozen,false);
 }finally{valid.db.close();}
});

test("stale observations, fingerprint mismatch, and expiry fail closed",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger);
  assert.throws(()=>ledger.approveIntent({intentId:"intent-1",fingerprint:"0".repeat(64),confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now}),/APPROVAL_FINGERPRINT_OR_PHRASE_MISMATCH/);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  assert.throws(()=>ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now-20000,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,openPositions:[],openOrders:[],equityUsdt:50},policy,now}),/RISK_SNAPSHOT_STALE/);
 } finally {db.close();}
});




test("atomic submission claim rechecks realized-loss and drawdown budgets after approval",async()=>{
 const {db,ledger,authority}=fixture();
 try{
  const {result}=await prepared(ledger);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  assert.throws(()=>ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,dailyRealizedLossUsdt:0.95,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,openPositions:[],openOrders:[],equityUsdt:50},policy,now}),/DAILY_LOSS_BUDGET_EXCEEDED/);
  assert.equal(ledger.getIntent("intent-1").state,S.APPROVED);
 }finally{db.close();}
});

test("unknown submission freezes new entries until read-only reconciliation proves terminal flat",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,
   confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,
   reconciledState:{observedAt:now,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,openPositions:[],openOrders:[],equityUsdt:50},policy,now});
  ledger.recordSubmissionOutcome({intentId:"intent-1",outcome:"UNKNOWN",now});
  assert.equal(ledger.getFreeze().frozen,true);
  await assert.rejects(()=>prepared(ledger,{intentId:"intent-blocked",instrumentId:"ETH-USDT-SWAP",
   notionalUsdt:10,clientOrderId:"cl-blocked",algoClientOrderId:"algo-blocked"}),/ACCOUNT_SCOPE_FROZEN/);
  const acknowledged=ledger.recordReconciliation({intentId:"intent-1",now:now+1000,observation:{
   verified:true,state:"ACKNOWLEDGED",clOrdId:"cl-1",observedAt:now+1000,
   exchangeOrderUpdatedAt:now,accountSnapshotAt:now,filledSize:"0",
   cumulativeFilledNotionalUsdt:0,remainingOrderNotionalUsdt:20,positionNotionalUsdt:0,
   reconciledFilledNotionalUsdt:0,positionReconciled:true,protectionVerified:false,parentTerminal:false
  }});
  assert.equal(acknowledged.scopeFrozen,true);
  const terminal=ledger.recordReconciliation({intentId:"intent-1",now:now+2000,observation:{
   verified:true,state:"CANCELED",clOrdId:"cl-1",observedAt:now+2000,
   exchangeOrderUpdatedAt:now+2000,accountSnapshotAt:now+2000,filledSize:"0",
   cumulativeFilledNotionalUsdt:0,remainingOrderNotionalUsdt:0,positionNotionalUsdt:0,
   reconciledFilledNotionalUsdt:0,positionReconciled:true,protectionVerified:false,parentTerminal:true
  }});
  assert.equal(terminal.scopeFrozen,false);
  assert.equal(ledger.getFreeze().frozen,false);
 } finally {db.close();}
});

test("submission rejection cannot release reservation without read-only exchange reconciliation",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,openPositions:[],openOrders:[],equityUsdt:50},policy,now});
  assert.throws(()=>ledger.recordSubmissionOutcome({intentId:"intent-1",outcome:"REJECTED",now}),/INVALID_SUBMISSION_OUTCOME/);
  assert.equal(ledger.getIntent("intent-1").state,S.SUBMITTING);
  assert.equal(ledger.getIntent("intent-1").reserved_notional_usdt,20);
 } finally {db.close();}
});

test("position reconciliation cannot use a snapshot taken before the fill observation",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,openPositions:[],openOrders:[],equityUsdt:50},policy,now});
  assert.equal(ledger.getNextReconciliationAt(),now+15000);
  ledger.recordSubmissionOutcome({intentId:"intent-1",outcome:"UNKNOWN",now});
  assert.throws(()=>ledger.recordReconciliation({intentId:"intent-1",now,observation:{
   verified:true,state:"FILLED",clOrdId:"cl-1",observedAt:now,exchangeOrderUpdatedAt:now,accountSnapshotAt:now-1,
   filledSize:"1",cumulativeFilledNotionalUsdt:20,remainingOrderNotionalUsdt:0,
   positionNotionalUsdt:20,reconciledFilledNotionalUsdt:20,
   protectionVerified:true,parentTerminal:true,positionReconciled:true
  }}),/INVALID_RECONCILIATION_OBSERVATION/);
 } finally {db.close();}
});

test("acknowledged unfilled parent does not freeze merely because attached TP/SL is pending",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,openPositions:[],openOrders:[],equityUsdt:50},policy,now});
  ledger.recordSubmissionOutcome({intentId:"intent-1",outcome:"ACKNOWLEDGED",exchangeOrderId:"exchange-1",now});
  const ack=ledger.recordReconciliation({intentId:"intent-1",now,observation:{
   verified:true,state:"ACKNOWLEDGED",clOrdId:"cl-1",observedAt:now,exchangeOrderUpdatedAt:now,accountSnapshotAt:now,filledSize:"0",
   cumulativeFilledNotionalUsdt:0,remainingOrderNotionalUsdt:20,positionNotionalUsdt:0,reconciledFilledNotionalUsdt:0,
   protectionVerified:false,parentTerminal:false,positionReconciled:false
  }});
  assert.equal(ack.state,"ACKNOWLEDGED");
  assert.equal(ack.scopeFrozen,false);
  assert.equal(ack.reservedNotionalUsdt,20);
 } finally {db.close();}
});

test("unprotected partial fill freezes the whole scope until terminal position and protection reconciliation",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,openPositions:[],openOrders:[],equityUsdt:50},policy,now});
  ledger.recordSubmissionOutcome({intentId:"intent-1",outcome:"UNKNOWN",now});
  const partial=ledger.recordReconciliation({intentId:"intent-1",now,observation:{
   verified:true,state:"PARTIALLY_FILLED",clOrdId:"cl-1",observedAt:now,exchangeOrderUpdatedAt:now,accountSnapshotAt:now,filledSize:"0.2",
   cumulativeFilledNotionalUsdt:4,remainingOrderNotionalUsdt:16,positionNotionalUsdt:0,reconciledFilledNotionalUsdt:0,
   protectionVerified:false,parentTerminal:false,positionReconciled:false
  }});
  assert.equal(partial.state,S.PARTIALLY_FILLED_UNPROTECTED);
  assert.equal(partial.scopeFrozen,true);
  const terminal=ledger.recordReconciliation({intentId:"intent-1",now:now+1000,observation:{
   verified:true,state:"CANCELED",clOrdId:"cl-1",observedAt:now+1000,exchangeOrderUpdatedAt:now+1000,accountSnapshotAt:now+1000,filledSize:"0.2",
   cumulativeFilledNotionalUsdt:4,remainingOrderNotionalUsdt:0,positionNotionalUsdt:0,reconciledFilledNotionalUsdt:4,
   protectionVerified:false,parentTerminal:true,positionReconciled:true
  }});
  assert.equal(terminal.state,S.CANCELED);
  assert.equal(terminal.scopeFrozen,false);
  assert.equal(ledger.getReconciliations("intent-1").length,2);
  assert.throws(()=>db.prepare("UPDATE okx_live_execution_reconciliations SET state='UNKNOWN'").run(),/append-only/);
  assert.throws(()=>db.prepare("DELETE FROM okx_live_execution_reconciliations").run(),/append-only/);
 } finally {db.close();}
});




test("moves reconciled filled exposure out of the pending-order reservation exactly once",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger,{notionalUsdt:20});
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,openPositions:[],openOrders:[],equityUsdt:50},policy,now});
  ledger.recordSubmissionOutcome({intentId:"intent-1",outcome:"ACKNOWLEDGED",exchangeOrderId:"exchange-1",now});
  const rec=ledger.recordReconciliation({intentId:"intent-1",now,observation:{
   verified:true,state:"PARTIALLY_FILLED",clOrdId:"cl-1",observedAt:now,exchangeOrderUpdatedAt:now,accountSnapshotAt:now,filledSize:"0.25",
   cumulativeFilledNotionalUsdt:5,remainingOrderNotionalUsdt:15,positionNotionalUsdt:5.5,reconciledFilledNotionalUsdt:5,
   protectionVerified:true,parentTerminal:false,positionReconciled:true
  }});
  assert.equal(rec.reservedNotionalUsdt,15);
  assert.equal(ledger.getIntent("intent-1").reserved_notional_usdt,15);
  const nextProposal=proposal("SOL-USDT-SWAP",29.5,"cl-next","algo-next");
  const next=await ledger.createIntent({intentId:"intent-next",proposal:nextProposal,
   riskDecision:{approved:true,policy,metrics:{modeledLossUsdt:0.1,modeledLossUnits:"10000000"},snapshot:{observedAt:now,openPositions:[{instrumentId:"BTC-USDT-SWAP",notionalUsdt:5.5}]}},
   now,expiresAt:now+60000});
  assert.equal(next.state,S.AWAITING_APPROVAL);
 } finally {db.close();}
});


test("fill observed before position snapshot remains fully reserved and is not undercounted",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger,{notionalUsdt:20});
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,openPositions:[],openOrders:[],equityUsdt:50},policy,now});
  ledger.recordSubmissionOutcome({intentId:"intent-1",outcome:"ACKNOWLEDGED",exchangeOrderId:"exchange-1",now});
  const filled=ledger.recordReconciliation({intentId:"intent-1",now,observation:{
   verified:true,state:"FILLED",clOrdId:"cl-1",observedAt:now,exchangeOrderUpdatedAt:now,accountSnapshotAt:now,filledSize:"1",
   cumulativeFilledNotionalUsdt:20,remainingOrderNotionalUsdt:0,positionNotionalUsdt:0,reconciledFilledNotionalUsdt:0,
   protectionVerified:true,parentTerminal:true,positionReconciled:false
  }});
  assert.equal(filled.state,"FILLED");
  assert.equal(filled.reservedNotionalUsdt,20);
  assert.equal(ledger.getIntent("intent-1").reserved_notional_usdt,20);
  await assert.rejects(()=>prepared(ledger,{intentId:"intent-next",instrumentId:"ETH-USDT-SWAP",notionalUsdt:31,clientOrderId:"cl-next",algoClientOrderId:"algo-next"}),/AGGREGATE_EXPOSURE_LIMIT/);
  const settled=ledger.recordReconciliation({intentId:"intent-1",now:now+1000,observation:{
   verified:true,state:"FILLED",clOrdId:"cl-1",observedAt:now+1000,exchangeOrderUpdatedAt:now+1000,accountSnapshotAt:now+1000,filledSize:"1",
   cumulativeFilledNotionalUsdt:20,remainingOrderNotionalUsdt:0,positionNotionalUsdt:20,reconciledFilledNotionalUsdt:20,
   protectionVerified:true,parentTerminal:true,positionReconciled:true
  }});
  assert.equal(settled.reservedNotionalUsdt,0);
  assert.equal(ledger.getIntent("intent-1").reserved_notional_usdt,0);
  const nextAfterPosition=await prepared(ledger,{intentId:"intent-next-2",instrumentId:"ETH-USDT-SWAP",notionalUsdt:30,clientOrderId:"cl-next-2",algoClientOrderId:"algo-next-2"});
  assert.equal(nextAfterPosition.result.state,S.AWAITING_APPROVAL);
 } finally {db.close();}
});

test("terminal canceled partial fill remains reserved until position snapshot includes it",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger,{notionalUsdt:20});
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,openPositions:[],openOrders:[],equityUsdt:50},policy,now});
  ledger.recordSubmissionOutcome({intentId:"intent-1",outcome:"UNKNOWN",now});
  const canceled=ledger.recordReconciliation({intentId:"intent-1",now,observation:{
   verified:true,state:"CANCELED",clOrdId:"cl-1",observedAt:now,exchangeOrderUpdatedAt:now,accountSnapshotAt:now,filledSize:"0.25",
   cumulativeFilledNotionalUsdt:5,remainingOrderNotionalUsdt:0,positionNotionalUsdt:0,reconciledFilledNotionalUsdt:0,
   protectionVerified:true,parentTerminal:true,positionReconciled:false
  }});
  assert.equal(canceled.reservedNotionalUsdt,5);
  const flat=ledger.recordReconciliation({intentId:"intent-1",now:now+1000,observation:{
   verified:true,state:"CANCELED",clOrdId:"cl-1",observedAt:now+1000,exchangeOrderUpdatedAt:now+1000,accountSnapshotAt:now+1000,filledSize:"0.25",
   cumulativeFilledNotionalUsdt:5,remainingOrderNotionalUsdt:0,positionNotionalUsdt:0,reconciledFilledNotionalUsdt:5,
   protectionVerified:false,parentTerminal:true,positionReconciled:true
  }});
  assert.equal(flat.reservedNotionalUsdt,0);
  assert.equal(flat.scopeFrozen,false);
 } finally {db.close();}
});

test("expired pending approvals transition terminal and release their reservation",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const first=proposal("BTC-USDT-SWAP",20,"cl-expired","algo-expired");
  await ledger.createIntent({intentId:"expired-intent",proposal:first,riskDecision:risk(),now,expiresAt:now+1000});
  const second=proposal("BTC-USDT-SWAP",20,"cl-fresh","algo-fresh");
  const fresh=await ledger.createIntent({intentId:"fresh-intent",proposal:second,riskDecision:risk(),now:now+1000,expiresAt:now+61000});
  assert.equal(fresh.state,S.AWAITING_APPROVAL);
  assert.equal(ledger.getIntent("expired-intent").state,S.EXPIRED);
  assert.deepEqual(ledger.getEvents("expired-intent").map(e=>e.event_type),["AWAITING_APPROVAL","EXPIRED"]);
 } finally {db.close();}
});



test("reviewer approval and rejection require the trusted authentication capability",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger);
  assert.equal(ledger.approvalAuthority,undefined);
  assert.throws(()=>ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,
   confirmationPhrase:"APPROVE intent-1",reviewer:"spoofed-reviewer",now}),/APPROVAL_AUTHORITY_REQUIRED/);
  assert.throws(()=>ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,
   confirmationPhrase:"APPROVE intent-1",reviewer:"spoofed-reviewer",authority:{},now}),/APPROVAL_AUTHORITY_REQUIRED/);
  assert.equal(ledger.getIntent("intent-1").state,S.AWAITING_APPROVAL);
  assert.equal(ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,
   confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer@example.test",authority,now}).approved,true);
 } finally {db.close();}
});

test("human rejection atomically releases a pending reservation",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger,{notionalUsdt:40});
  const rejected=ledger.rejectIntent({intentId:"intent-1",fingerprint:result.fingerprint,
   confirmationPhrase:"REJECT intent-1",reviewer:"reviewer@example.test",authority,now});
  assert.equal(rejected.rejected,true);
  assert.equal(ledger.getIntent("intent-1").state,S.REJECTED);
  assert.equal(ledger.getIntent("intent-1").reserved_notional_usdt,0);
  assert.equal(ledger.getIntent("intent-1").rejected_at,now);
  assert.equal(ledger.getIntent("intent-1").approved_at,null);
  const next=await prepared(ledger,{intentId:"intent-next",instrumentId:"ETH-USDT-SWAP",notionalUsdt:40,clientOrderId:"cl-next",algoClientOrderId:"algo-next"});
  assert.equal(next.result.state,S.AWAITING_APPROVAL);
  assert.deepEqual(ledger.getEvents("intent-1").map(e=>e.event_type),["AWAITING_APPROVAL","REJECTED"]);
 } finally {db.close();}
});

test("submission cannot loosen the risk policy after approval",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  assert.throws(()=>ledger.claimSubmission({
   intentId:"intent-1",fingerprint:result.fingerprint,
   reconciledState:{observedAt:now,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,openPositions:[],openOrders:[],equityUsdt:50},
   policy:{...policy,maxAggregateExposureUsdt:100},now
  }),/RISK_POLICY_CHANGED_AFTER_APPROVAL/);
 } finally {db.close();}
});



test("any approved risk-policy field change invalidates the one-time approval",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,
   confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  assert.throws(()=>ledger.claimSubmission({
   intentId:"intent-1",fingerprint:result.fingerprint,
   reconciledState:{observedAt:now,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,openPositions:[],openOrders:[],equityUsdt:50},
   policy:{...policy,maxDailyLossUsdt:1},now
  }),/RISK_POLICY_CHANGED_AFTER_APPROVAL/);
  assert.equal(ledger.getIntent("intent-1").state,S.APPROVED);
 } finally {db.close();}
});

test("rejects stale position snapshots and regressing cumulative fills",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,openPositions:[],openOrders:[],equityUsdt:50},policy,now});
  ledger.recordSubmissionOutcome({intentId:"intent-1",outcome:"UNKNOWN",now});
  assert.throws(()=>ledger.recordReconciliation({intentId:"intent-1",now,observation:{
   verified:true,state:"ACKNOWLEDGED",clOrdId:"cl-1",observedAt:now,exchangeOrderUpdatedAt:now,accountSnapshotAt:now-20000,
   filledSize:"0",cumulativeFilledNotionalUsdt:0,remainingOrderNotionalUsdt:20,
   positionNotionalUsdt:0,reconciledFilledNotionalUsdt:0,positionReconciled:false,
   protectionVerified:false,parentTerminal:false
  }}),/RECONCILIATION_OBSERVATION_STALE/);
  ledger.recordReconciliation({intentId:"intent-1",now,observation:{
   verified:true,state:"PARTIALLY_FILLED",clOrdId:"cl-1",observedAt:now,exchangeOrderUpdatedAt:now,accountSnapshotAt:now,
   filledSize:"0.5",cumulativeFilledNotionalUsdt:10,remainingOrderNotionalUsdt:10,
   positionNotionalUsdt:0,reconciledFilledNotionalUsdt:0,positionReconciled:false,
   protectionVerified:false,parentTerminal:false
  }});
  assert.throws(()=>ledger.recordReconciliation({intentId:"intent-1",now:now+1000,observation:{
   verified:true,state:"PARTIALLY_FILLED",clOrdId:"cl-1",observedAt:now+1000,exchangeOrderUpdatedAt:now+1000,accountSnapshotAt:now+1000,
   filledSize:"0.4",cumulativeFilledNotionalUsdt:8,remainingOrderNotionalUsdt:12,
   positionNotionalUsdt:0,reconciledFilledNotionalUsdt:0,positionReconciled:false,
   protectionVerified:false,parentTerminal:false
  }}),/CUMULATIVE_FILL_SIZE_REGRESSION/);
 } finally {db.close();}
});


test("recovers a crashed SUBMITTING intent as UNKNOWN and schedules read-only reconciliation",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,openPositions:[],openOrders:[],equityUsdt:50},policy,now});
  ledger.freezeScope({intentId:"intent-1",reason:"MONITOR_FAILED",now});
  assert.deepEqual(ledger.listReconciliationCandidates({now:now+1000}),[]);
  const due=ledger.listReconciliationCandidates({now:now+16000,submissionTimeoutMs:15000});
  assert.equal(ledger.getIntent("intent-1").state,S.UNKNOWN);
  assert.equal(due.length,1);
  assert.equal(due[0].intentId,"intent-1");
  assert.equal(due[0].state,S.UNKNOWN);
  assert.equal(due[0].nextReconcileAt,now+16000);
  assert.equal(ledger.getEvents("intent-1").some(e=>e.event_type==="SUBMISSION_RECOVERED_AS_UNKNOWN"),true);
  assert.deepEqual(ledger.getFreeze(),{frozen:true,reason:"MONITOR_FAILED"});
 } finally {db.close();}
});



test("freeze-owning terminal intent stays scheduled until other reservations expire",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger,{intentId:"intent-a",clientOrderId:"cl-a",algoClientOrderId:"algo-a"});
  await prepared(ledger,{intentId:"intent-b",instrumentId:"ETH-USDT-SWAP",clientOrderId:"cl-b",algoClientOrderId:"algo-b"});
  ledger.approveIntent({intentId:"intent-a",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-a",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-a",fingerprint:result.fingerprint,reconciledState:{observedAt:now,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,openPositions:[],openOrders:[],equityUsdt:50},policy,now});
  ledger.recordSubmissionOutcome({intentId:"intent-a",outcome:"UNKNOWN",now});
  const rejected={verified:true,state:"REJECTED",clOrdId:"cl-a",observedAt:now+1000,exchangeOrderUpdatedAt:now+1000,accountSnapshotAt:now+1000,
   filledSize:"0",cumulativeFilledNotionalUsdt:0,remainingOrderNotionalUsdt:0,positionNotionalUsdt:0,reconciledFilledNotionalUsdt:0,
   positionReconciled:true,protectionVerified:false,parentTerminal:true};
  const first=ledger.recordReconciliation({intentId:"intent-a",observation:rejected,now:now+1000});
  assert.equal(first.state,S.REJECTED);
  assert.equal(first.scopeFrozen,true);
  assert.ok(ledger.getNextReconciliationAt()!==null);
  const dueWhileFrozen=ledger.listReconciliationCandidates({now:now+6000});
  assert.equal(dueWhileFrozen.some(x=>x.intentId==="intent-a"),true);
  const afterExpiry=ledger.listReconciliationCandidates({now:now+60000});
  assert.equal(ledger.getIntent("intent-b").state,S.EXPIRED);
  assert.equal(afterExpiry.some(x=>x.intentId==="intent-a"),true);
  const second=ledger.recordReconciliation({intentId:"intent-a",observation:{...rejected,observedAt:now+61000,exchangeOrderUpdatedAt:now+61000,accountSnapshotAt:now+61000},now:now+61000});
  assert.equal(second.scopeFrozen,false);
  assert.deepEqual(ledger.getFreeze(),{frozen:false,reason:null});
  assert.equal(ledger.getNextReconciliationAt(),null);
 } finally {db.close();}
});

test("does not clear a scope freeze while another terminal intent still owns an unresolved failure",async()=>{
 const {db,ledger,authority}=fixture();
 try{
  const a=await prepared(ledger,{intentId:"intent-a",clientOrderId:"cl-a",algoClientOrderId:"algo-a"});
  const b=await prepared(ledger,{intentId:"intent-b",instrumentId:"ETH-USDT-SWAP",clientOrderId:"cl-b",algoClientOrderId:"algo-b"});
  for(const [id,value] of [["intent-a",a],["intent-b",b]]){
   ledger.approveIntent({intentId:id,fingerprint:value.result.fingerprint,confirmationPhrase:"APPROVE "+id,reviewer:"reviewer",authority,now});
   ledger.claimSubmission({intentId:id,fingerprint:value.result.fingerprint,reconciledState:{observedAt:now,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,openPositions:[],openOrders:[],equityUsdt:50},policy,now});
  }
  ledger.recordSubmissionOutcome({intentId:"intent-a",outcome:"UNKNOWN",now});
  ledger.recordSubmissionOutcome({intentId:"intent-b",outcome:"UNKNOWN",now});
  const rejected=id=>({verified:true,state:"REJECTED",clOrdId:id==="intent-a"?"cl-a":"cl-b",
   observedAt:now+1000,exchangeOrderUpdatedAt:now+1000,accountSnapshotAt:now+1000,
   filledSize:"0",cumulativeFilledNotionalUsdt:0,remainingOrderNotionalUsdt:0,
   positionNotionalUsdt:0,reconciledFilledNotionalUsdt:0,positionReconciled:true,
   protectionVerified:false,parentTerminal:true});
  ledger.recordReconciliation({intentId:"intent-a",observation:rejected("intent-a"),now:now+1000});
  assert.equal(ledger.getIntent("intent-a").state,S.REJECTED);
  assert.equal(ledger.getFreeze().frozen,true);
  ledger.recordReconciliation({intentId:"intent-b",observation:rejected("intent-b"),now:now+1000});
  assert.deepEqual(ledger.getFreeze(),{frozen:false,reason:null});
 }finally{db.close();}
});

test("schedules a null-deadline terminal position for immediate alarm recovery",async()=>{
 const {db,ledger,authority}=fixture();
 try{
  const {result}=await prepared(ledger);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,openPositions:[],openOrders:[],equityUsdt:50},policy,now});
  ledger.recordSubmissionOutcome({intentId:"intent-1",outcome:"ACKNOWLEDGED",exchangeOrderId:"ord-1",now});
  ledger.recordReconciliation({intentId:"intent-1",now:now+1000,observation:{
   verified:true,state:"FILLED",clOrdId:"cl-1",observedAt:now+1000,exchangeOrderUpdatedAt:now+1000,
   accountSnapshotAt:now+1000,filledSize:"1",cumulativeFilledNotionalUsdt:20,
   remainingOrderNotionalUsdt:0,positionNotionalUsdt:20,reconciledFilledNotionalUsdt:20,
   positionReconciled:true,protectionVerified:true,parentTerminal:true
  }});
  db.prepare("UPDATE okx_live_execution_intents SET next_reconcile_at=NULL WHERE intent_id=?").run("intent-1");
  assert.equal(ledger.getNextReconciliationAt(),now);
  assert.equal(ledger.listReconciliationCandidates({now}).some(x=>x.intentId==="intent-1"),true);
 }finally{db.close();}
});

test("does not keep an alarm for a flat terminal intent without a freeze owner",async()=>{
 const {db,ledger,authority}=fixture();
 try{
  const {result}=await prepared(ledger);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,openPositions:[],openOrders:[],equityUsdt:50},policy,now});
  ledger.recordSubmissionOutcome({intentId:"intent-1",outcome:"ACKNOWLEDGED",exchangeOrderId:"ord-1",now});
  ledger.recordReconciliation({intentId:"intent-1",now:now+1000,observation:{
   verified:true,state:"REJECTED",clOrdId:"cl-1",observedAt:now+1000,exchangeOrderUpdatedAt:now+1000,
   accountSnapshotAt:now+1000,filledSize:"0",cumulativeFilledNotionalUsdt:0,
   remainingOrderNotionalUsdt:0,positionNotionalUsdt:0,reconciledFilledNotionalUsdt:0,
   positionReconciled:true,protectionVerified:false,parentTerminal:true
  }});
  assert.equal(ledger.getNextReconciliationAt(),null);
 }finally{db.close();}
});

test("keeps terminal filled positions under monitoring and freezes if protection later disappears",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,openPositions:[],openOrders:[],equityUsdt:50},policy,now});
  ledger.recordSubmissionOutcome({intentId:"intent-1",outcome:"ACKNOWLEDGED",exchangeOrderId:"ord-1",now});
  const protectedFill={verified:true,state:"FILLED",clOrdId:"cl-1",observedAt:now+1000,exchangeOrderUpdatedAt:now+1000,accountSnapshotAt:now+1000,
   filledSize:"1",cumulativeFilledNotionalUsdt:20,remainingOrderNotionalUsdt:0,positionNotionalUsdt:20,reconciledFilledNotionalUsdt:20,
   positionReconciled:true,protectionVerified:true,parentTerminal:true};
  const first=ledger.recordReconciliation({intentId:"intent-1",observation:protectedFill,now:now+1000});
  assert.equal(first.state,S.FILLED);
  assert.equal(first.reservedNotionalUsdt,0);
  const due=ledger.listReconciliationCandidates({now:now+6000});
  assert.equal(due.length,1);
  assert.equal(due[0].intentId,"intent-1");
  const unprotected={...protectedFill,observedAt:now+7000,exchangeOrderUpdatedAt:now+7000,accountSnapshotAt:now+7000,protectionVerified:false};
  const second=ledger.recordReconciliation({intentId:"intent-1",observation:unprotected,now:now+7000});
  assert.equal(second.state,S.PROTECTION_FAILED);
  assert.equal(second.scopeFrozen,true);
  assert.equal(ledger.getFreeze().frozen,true);
 } finally {db.close();}
});

test("expired approvals are excluded from reconciliation and release reservations",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  await prepared(ledger,{notionalUsdt:40});
  assert.deepEqual(ledger.listReconciliationCandidates({now:now+60000}),[]);
  assert.equal(ledger.getIntent("intent-1").state,S.EXPIRED);
  assert.equal(ledger.getIntent("intent-1").reserved_notional_usdt,0);
  assert.equal(ledger.getIntent("intent-1").next_reconcile_at,null);
 } finally {db.close();}
});


test("unresolved order lookups persist a retry deadline for the Durable Object alarm",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,openPositions:[],openOrders:[],equityUsdt:50},policy,now});
  ledger.recordSubmissionOutcome({intentId:"intent-1",outcome:"UNKNOWN",now});
  const deferred=ledger.deferReconciliation({intentId:"intent-1",reason:"ORDER_LOOKUP_NOT_FOUND",now,retryAfterMs:15000});
  assert.equal(deferred.nextReconcileAt,now+15000);
  assert.equal(ledger.getNextReconciliationAt(),now+15000);
  assert.deepEqual(ledger.listReconciliationCandidates({now:now+5000}),[]);
  const due=ledger.listReconciliationCandidates({now:now+15000});
  assert.equal(due.length,1);
  assert.equal(due[0].intentId,"intent-1");
 } finally {db.close();}
});

test("append-only event history rejects update and delete",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  await prepared(ledger);
  assert.throws(()=>db.prepare("UPDATE okx_live_execution_events SET event_type='CORRUPTED'").run(),/append-only/);
  assert.throws(()=>db.prepare("DELETE FROM okx_live_execution_events").run(),/append-only/);
 } finally {db.close();}
});

test("restart freeze-owner backfill excludes never-submitted pending and rejected intents",async()=>{
 const {db,ledger,authority,storage}=fixture();
 try {
  const pending=await prepared(ledger,{intentId:"pending",instrumentId:"BTC-USDT-SWAP",clientOrderId:"cl-pending",algoClientOrderId:"algo-pending"});
  const rejected=await prepared(ledger,{intentId:"rejected",instrumentId:"ETH-USDT-SWAP",clientOrderId:"cl-rejected",algoClientOrderId:"algo-rejected"});
  ledger.rejectIntent({intentId:"rejected",fingerprint:rejected.result.fingerprint,
   confirmationPhrase:"REJECT rejected",reviewer:"reviewer",authority,now});
  const submitted=await prepared(ledger,{intentId:"submitted",instrumentId:"SOL-USDT-SWAP",clientOrderId:"cl-submitted",algoClientOrderId:"algo-submitted"});
  ledger.approveIntent({intentId:"submitted",fingerprint:submitted.result.fingerprint,
   confirmationPhrase:"APPROVE submitted",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"submitted",fingerprint:submitted.result.fingerprint,
   reconciledState:{observedAt:now,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,openPositions:[],openOrders:[],equityUsdt:50},policy,now});
  ledger.recordSubmissionOutcome({intentId:"submitted",outcome:"UNKNOWN",now});
  ledger.freezeScope({intentId:"submitted",reason:"MONITOR_FAILED",now});
  db.prepare("INSERT INTO okx_live_execution_freeze_owners(scope_id,intent_id,reason,created_at) VALUES(?,?,?,?)")
   .run("live-account-scope-1","pending","LEGACY_SCOPE_FREEZE",now);
  db.prepare("INSERT INTO okx_live_execution_freeze_owners(scope_id,intent_id,reason,created_at) VALUES(?,?,?,?)")
   .run("live-account-scope-1","rejected","LEGACY_SCOPE_FREEZE",now);
  const restarted=new OkxLiveExecutionLedger({storage},{scopeId:"live-account-scope-1",
   cryptoProvider:globalThis.crypto,clock:()=>now,approvalAuthority:authority,cancellationAuthority:Object.freeze({trustedCancellationBoundary:true})});
  assert.equal(restarted.getFreeze().frozen,true);
  const owners=db.prepare("SELECT intent_id FROM okx_live_execution_freeze_owners WHERE scope_id=? ORDER BY intent_id")
   .all("live-account-scope-1").map(row=>row.intent_id);
  assert.deepEqual(owners,["submitted"]);
 } finally {db.close();}
});


function cancellationSnapshots(p, filledSize = "0") {
 const parentOrder={
  observedAt:now,instId:p.instrumentId,clOrdId:p.clientOrderId,ordId:"exchange-1",
  state:filledSize==="0"?"live":"partially_filled",side:"buy",tdMode:"isolated",ordType:"limit",
  sz:p.sz,px:p.px,accFillSz:filledSize,uTime:String(now),attachAlgoClOrdId:p.algoClientOrderId
 };
 const algoOrder=filledSize==="0"?null:{
  instId:p.instrumentId,algoClOrdId:p.algoClientOrderId,state:"live",
  tpTriggerPx:p.tpTriggerPx,slTriggerPx:p.slTriggerPx,
  tpTriggerPxType:"mark",slTriggerPxType:"mark",tpOrdPx:"-1",slOrdPx:"-1",sz:p.sz
 };
 return {parentOrder,algoOrder};
}
async function submittedForCancellation(ledger,authority,values={}) {
 const {result,p}=await prepared(ledger,values);
 ledger.approveIntent({intentId:result.intentId,fingerprint:result.fingerprint,
  confirmationPhrase:"APPROVE "+result.intentId,reviewer:"reviewer",authority,now});
 ledger.claimSubmission({intentId:result.intentId,fingerprint:result.fingerprint,
  reconciledState:{observedAt:now,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,openPositions:[],openOrders:[],equityUsdt:50},policy,now});
 ledger.recordSubmissionOutcome({intentId:result.intentId,outcome:"ACKNOWLEDGED",
  exchangeOrderId:"exchange-1",now});
 return {result,p};
}

test("durably claims a parent cancellation once after exact unfilled parent verification",async()=>{
 const {db,ledger,authority}=fixture();
 try{
  const {result,p}=await submittedForCancellation(ledger,authority);
  const snapshots=cancellationSnapshots(p);
  const claim=ledger.claimCancellation({intentId:result.intentId,fingerprint:result.fingerprint,...snapshots,now});
  assert.equal(claim.claimed,true);
  assert.equal(claim.status,"CLAIMED");
  assert.equal(claim.exchangeOrderId,"exchange-1");
  assert.match(claim.operationId,/^[0-9a-f-]{36}$/i);
  assert.throws(()=>ledger.claimCancellation({intentId:result.intentId,fingerprint:result.fingerprint,...snapshots,now}),/CANCELLATION_ALREADY_CLAIMED/);
  assert.deepEqual(ledger.getEvents(result.intentId).map(e=>e.event_type).slice(-1),["CANCEL_CLAIMED"]);
 }finally{db.close();}
});

test("automatic cancellation refuses a partially filled parent without activated protection",async()=>{
 const {db,ledger,authority}=fixture();
 try{
  const {result,p}=await submittedForCancellation(ledger,authority);
  const snapshots=cancellationSnapshots(p,"0.5");
  assert.throws(()=>ledger.claimCancellation({intentId:result.intentId,fingerprint:result.fingerprint,...snapshots,now}),/CANCELLATION_PARENT_ORDER_MISMATCH/);
  assert.equal(ledger.getEvents(result.intentId).some(e=>e.event_type==="CANCEL_CLAIMED"),false);
 }finally{db.close();}
});

test("cancellation claim rejects stale, mismatched, terminal, and unprotected order snapshots",async()=>{
 const {db,ledger,authority}=fixture();
 try{
  const {result,p}=await submittedForCancellation(ledger,authority);
  const good=cancellationSnapshots(p);
  assert.throws(()=>ledger.claimCancellation({intentId:result.intentId,fingerprint:result.fingerprint,
   parentOrder:{...good.parentOrder,observedAt:now-6000},algoOrder:good.algoOrder,now}),/CANCELLATION_ORDER_SNAPSHOT_STALE/);
  assert.throws(()=>ledger.claimCancellation({intentId:result.intentId,fingerprint:result.fingerprint,
   parentOrder:{...good.parentOrder,ordId:"other-order"},algoOrder:good.algoOrder,now}),/CANCELLATION_PARENT_ORDER_MISMATCH/);
  assert.throws(()=>ledger.claimCancellation({intentId:result.intentId,fingerprint:result.fingerprint,
   parentOrder:{...good.parentOrder,state:"canceled"},algoOrder:good.algoOrder,now}),/CANCELLATION_PARENT_ORDER_MISMATCH/);
  assert.throws(()=>ledger.claimCancellation({intentId:result.intentId,fingerprint:result.fingerprint,
   parentOrder:good.parentOrder,algoOrder:{...good.algoOrder,slTriggerPx:"18000"},now}),/UNEXPECTED_ACTIVE_ATTACHED_ALGO_FOR_UNFILLED_PARENT/);
  assert.equal(ledger.getEvents(result.intentId).some(e=>e.event_type==="CANCEL_CLAIMED"),false);
 }finally{db.close();}
});

test("unknown cancellation outcome freezes the account scope and requires independent terminal verification",async()=>{
 const {db,ledger,authority}=fixture();
 try{
  const {result,p}=await submittedForCancellation(ledger,authority);
  const snapshots=cancellationSnapshots(p);
  const claim=ledger.claimCancellation({intentId:result.intentId,fingerprint:result.fingerprint,...snapshots,now});
  const unknown=ledger.recordCancellationOutcome({intentId:result.intentId,operationId:claim.operationId,outcome:"UNKNOWN",now:now+1000});
  assert.equal(unknown.scopeFrozen,true);
  assert.equal(ledger.getFreeze().frozen,true);
  assert.throws(()=>ledger.recordCancellationOutcome({intentId:result.intentId,operationId:claim.operationId,outcome:"ACKNOWLEDGED",now:now+1100}),/CANCELLATION_NOT_CLAIMED/);
  const evidence={
   verified:true,state:"CANCELED",clOrdId:"cl-1",observedAt:now+2000,
   exchangeOrderUpdatedAt:now+2000,accountSnapshotAt:now+2000,filledSize:"0",
   parentTerminal:true,positionReconciled:true,protectionVerified:false,positionNotionalUsdt:0
  };
  assert.throws(()=>ledger.recordCancellationVerification({intentId:result.intentId,operationId:claim.operationId,observation:evidence,now:now+2000}),/CANCELLATION_RECONCILIATION_REQUIRED/);
  const reconciled=ledger.recordReconciliation({intentId:result.intentId,now:now+2000,observation:{
   ...evidence,cumulativeFilledNotionalUsdt:0,remainingOrderNotionalUsdt:0,reconciledFilledNotionalUsdt:0
  }});
  assert.equal(reconciled.state,"CANCELED");
  const verified=ledger.recordCancellationVerification({intentId:result.intentId,operationId:claim.operationId,observation:evidence,now:now+2001});
  assert.equal(verified.status,"VERIFIED_TERMINAL");
  assert.equal(verified.terminalState,"CANCELED");
  assert.throws(()=>ledger.recordCancellationVerification({intentId:result.intentId,operationId:claim.operationId,observation:evidence,now:now+3000}),/CANCELLATION_OUTCOME_REQUIRED/);
  assert.equal(ledger.getFreeze().frozen,false);
 }finally{db.close();}
});


test("cancellation verification accepts a parent fill after a verified OCO exit leaves the account flat",async()=>{
 const {db,ledger,authority}=fixture();
 try{
  const {result,p}=await submittedForCancellation(ledger,authority);
  const snapshots=cancellationSnapshots(p);
  const claim=ledger.claimCancellation({intentId:result.intentId,fingerprint:result.fingerprint,...snapshots,now});
  ledger.recordCancellationOutcome({intentId:result.intentId,operationId:claim.operationId,outcome:"ACKNOWLEDGED",now:now+1000});
  const evidence={
   verified:true,state:"FILLED",clOrdId:"cl-1",observedAt:now+2000,
   exchangeOrderUpdatedAt:now+2000,accountSnapshotAt:now+2000,filledSize:"1",
   cumulativeFilledNotionalUsdt:20,remainingOrderNotionalUsdt:0,
   reconciledFilledNotionalUsdt:20,positionNotionalUsdt:0,
   parentTerminal:true,positionReconciled:true,protectionVerified:false
  };
  const reconciled=ledger.recordReconciliation({intentId:result.intentId,now:now+2000,observation:evidence});
  assert.equal(reconciled.state,"FILLED");
  const verified=ledger.recordCancellationVerification({
   intentId:result.intentId,operationId:claim.operationId,observation:evidence,now:now+2001
  });
  assert.equal(verified.status,"VERIFIED_TERMINAL");
  assert.equal(verified.terminalState,"FILLED");
 }finally{db.close();}
});

test("cancellation verification still requires protection for residual filled exposure",async()=>{
 const {db,ledger,authority}=fixture();
 try{
  const {result,p}=await submittedForCancellation(ledger,authority);
  const snapshots=cancellationSnapshots(p);
  const claim=ledger.claimCancellation({intentId:result.intentId,fingerprint:result.fingerprint,...snapshots,now});
  ledger.recordCancellationOutcome({intentId:result.intentId,operationId:claim.operationId,outcome:"ACKNOWLEDGED",now:now+1000});
  const evidence={
   verified:true,state:"FILLED",clOrdId:"cl-1",observedAt:now+2000,
   exchangeOrderUpdatedAt:now+2000,accountSnapshotAt:now+2000,filledSize:"1",
   cumulativeFilledNotionalUsdt:20,remainingOrderNotionalUsdt:0,
   reconciledFilledNotionalUsdt:20,positionNotionalUsdt:1,
   parentTerminal:true,positionReconciled:true,protectionVerified:false
  };
  ledger.recordReconciliation({intentId:result.intentId,now:now+2000,observation:evidence});
  assert.throws(()=>ledger.recordCancellationVerification({
   intentId:result.intentId,operationId:claim.operationId,observation:evidence,now:now+2001
  }),/CANCELLATION_POSITION_NOT_PROTECTED/);
 }finally{db.close();}
});

test("atomic Live submission claim counts pending-order exposure and requires complete open-order snapshots",async()=>{
 const {db,ledger,authority}=fixture();
 try {
  const {result}=await prepared(ledger);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer@example.test",authority,now});
  assert.throws(()=>ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,equityUsdt:50,openPositions:[],openOrders:[{instrumentId:"ETH-USDT-SWAP",reduceOnly:false,notionalUsdt:40,marginUsdt:20}]},policy,now}),/AGGREGATE_EXPOSURE_LIMIT/);
  assert.throws(()=>ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{observedAt:now,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,equityUsdt:50,openPositions:[]},policy,now}),/INVALID_SUBMISSION_CLAIM/);
 } finally { db.close(); }
});

test("atomic claim deduplicates an exchange pending order already represented by its durable reservation",async()=>{
 const {db,ledger,authority}=fixture();
 try{
  const first=await prepared(ledger,{intentId:"first",instrumentId:"BTC-USDT-SWAP",notionalUsdt:20,clientOrderId:"cl-first",algoClientOrderId:"algo-first"});
  ledger.approveIntent({intentId:"first",fingerprint:first.result.fingerprint,confirmationPhrase:"APPROVE first",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"first",fingerprint:first.result.fingerprint,reconciledState:{observedAt:now,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,openPositions:[],openOrders:[],equityUsdt:50},policy,now});
  ledger.recordSubmissionOutcome({intentId:"first",outcome:"ACKNOWLEDGED",exchangeOrderId:"exchange-first",now});
  const second=await prepared(ledger,{intentId:"second",instrumentId:"ETH-USDT-SWAP",notionalUsdt:20,clientOrderId:"cl-second",algoClientOrderId:"algo-second"});
  ledger.approveIntent({intentId:"second",fingerprint:second.result.fingerprint,confirmationPhrase:"APPROVE second",reviewer:"reviewer",authority,now});
  const claim=ledger.claimSubmission({intentId:"second",fingerprint:second.result.fingerprint,reconciledState:{observedAt:now+1,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,openPositions:[],openOrders:[{instrumentId:"BTC-USDT-SWAP",clientOrderId:"cl-first",orderId:"exchange-first",reduceOnly:false,notionalUsdt:20,marginUsdt:10}],equityUsdt:50},policy,now:now+1});
  assert.equal(claim.claimed,true);
 }finally{db.close();}
});

test("operator emergency STOP is authority-gated, durable across restart, and blocks new Live intents",async()=>{
 const {db,ledger,authority,storage}=fixture();
 try {
  assert.throws(()=>ledger.activateOperatorKillSwitch({actor:"reviewer",now}),/OPERATOR_KILL_SWITCH_AUTHORITY_REQUIRED/);
  const activated=ledger.activateOperatorKillSwitch({reason:"OPERATOR_EMERGENCY_STOP",actor:"reviewer",authority,now});
  assert.deepEqual(activated,{active:true,reason:"OPERATOR_EMERGENCY_STOP",actor:"reviewer",activatedAt:now});
  assert.deepEqual(ledger.getFreeze(),{frozen:true,reason:"OPERATOR_EMERGENCY_STOP"});
  const restarted=new OkxLiveExecutionLedger({storage},{scopeId:"live-account-scope-1",cryptoProvider:globalThis.crypto,clock:()=>now,approvalAuthority:authority,cancellationAuthority:Object.freeze({trustedCancellationBoundary:true})});
  assert.deepEqual(restarted.getFreeze(),{frozen:true,reason:"OPERATOR_EMERGENCY_STOP"});
  await assert.rejects(()=>prepared(restarted,{intentId:"blocked-after-stop",clientOrderId:"stop-cl",algoClientOrderId:"stop-algo"}),/ACCOUNT_SCOPE_FROZEN/);
  assert.throws(()=>db.exec("DELETE FROM okx_live_operator_kill_switch"),/append-only/);
 } finally {db.close();}
});


test("atomic daily-loss recheck consumes persisted exact modeled-loss units", async () => {
  const {db,ledger,authority}=fixture();
  try {
    const exactUnits="7943855896936276";
    const highPolicy={...policy,capitalUsdt:89000000,maxAggregateExposureUsdt:89000000,
      dailyLossLimitUsdt:79438558.96936278,weeklyLossLimitUsdt:89000000,
      maxDrawdownUsdt:89000000,maxLossPerTradeUsdt:79438558.96936278};
    const highProposal=proposal("BTC-USDT-SWAP",20,"cl-exact-loss","algo-exact-loss");
    const created=await ledger.createIntent({intentId:"intent-exact-loss",proposal:highProposal,
      riskDecision:{approved:true,policy:highPolicy,metrics:{modeledLossUsdt:79438558.96936275,modeledLossUnits:exactUnits},
        snapshot:{observedAt:now,equityUsdt:89000000,openPositions:[]}},now,expiresAt:now+60000});
    assert.equal(ledger.getIntent("intent-exact-loss").proposal.modeledLossUnits,exactUnits);
    ledger.approveIntent({intentId:"intent-exact-loss",fingerprint:created.fingerprint,
      confirmationPhrase:"APPROVE intent-exact-loss",reviewer:"reviewer",authority,now});
    assert.throws(()=>ledger.claimSubmission({intentId:"intent-exact-loss",fingerprint:created.fingerprint,
      reconciledState:{observedAt:now,dailyRealizedLossUsdt:0.00000002,weeklyRealizedLossUsdt:0,
        strategyDrawdownUsdt:0,openPositions:[],openOrders:[],equityUsdt:89000000},policy:highPolicy,now}),
      /DAILY_LOSS_BUDGET_EXCEEDED/);
    assert.equal(ledger.getIntent("intent-exact-loss").state,S.APPROVED);
  } finally {db.close();}
});

test("reconciles a short sell fill with favorable price improvement above the approved limit notional",async()=>{
 const {db,ledger,authority}=fixture();
 try{
  const p=proposal("BTC-USDT-SWAP",2,"cl-short-improve","algo-short-improve");
  p.direction="short";p.side="short";p.orderBodyJson=JSON.stringify({...JSON.parse(p.orderBodyJson),side:"sell"});
  const created=await ledger.createIntent({intentId:"short-improve",proposal:p,riskDecision:risk(),now,expiresAt:now+60000});
  ledger.approveIntent({intentId:"short-improve",fingerprint:created.fingerprint,confirmationPhrase:"APPROVE short-improve",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"short-improve",fingerprint:created.fingerprint,reconciledState:{observedAt:now,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,openPositions:[],openOrders:[],equityUsdt:50},policy,now});
  ledger.recordSubmissionOutcome({intentId:"short-improve",outcome:"ACKNOWLEDGED",exchangeOrderId:"exchange-short-improve",now});
  const result=ledger.recordReconciliation({intentId:"short-improve",now,observation:{
   verified:true,state:"FILLED",clOrdId:"cl-short-improve",observedAt:now,exchangeOrderUpdatedAt:now,accountSnapshotAt:now,
   filledSize:"1",remainingSize:"0",cumulativeFilledNotionalUsdt:2.1,remainingOrderNotionalUsdt:0,
   positionNotionalUsdt:2.1,reconciledFilledNotionalUsdt:2.1,
   protectionVerified:true,parentTerminal:true,positionReconciled:true
  }});
  assert.equal(result.state,"FILLED");
  assert.equal(result.reservedNotionalUsdt,0);
  assert.equal(ledger.getIntent("short-improve").reserved_notional_usdt,0);
 }finally{db.close();}
});


test("intent creation conservatively rounds valid position exposure with more than eight decimals",async()=>{
 const {db,ledger}=fixture();
 try{
  const decision=risk();
  decision.snapshot.openPositions=[{instrumentId:"ETH-USDT-SWAP",notionalUsdt:1.234567891}];
  const p=proposal("BTC-USDT-SWAP",20,"cl-precision","algo-precision");
  const result=await ledger.createIntent({intentId:"intent-precision",proposal:p,riskDecision:decision,now,expiresAt:now+60000});
  assert.equal(result.state,S.AWAITING_APPROVAL);
 }finally{db.close();}
});

test("FILLED terminal parent must account for the full approved contract size",async()=>{
 const {db,ledger,authority}=fixture();
 try{
  const {result}=await prepared(ledger);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,reconciledState:{
   observedAt:now,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,
   openPositions:[],openOrders:[],equityUsdt:50
  },policy,now});
  ledger.recordSubmissionOutcome({intentId:"intent-1",outcome:"ACKNOWLEDGED",exchangeOrderId:"exchange-1",now});
  assert.throws(()=>ledger.recordReconciliation({intentId:"intent-1",now:now+1000,observation:{
   verified:true,state:"FILLED",clOrdId:"cl-1",observedAt:now+1000,
   exchangeOrderUpdatedAt:now+1000,accountSnapshotAt:now+1000,filledSize:"0.5",remainingSize:"0",
   cumulativeFilledNotionalUsdt:10,remainingOrderNotionalUsdt:0,positionNotionalUsdt:10,
   reconciledFilledNotionalUsdt:10,positionReconciled:true,protectionVerified:true,parentTerminal:true
  }}),/FILLED_SIZE_MISMATCH/);
 }finally{db.close();}
});


test("high-precision proposal reservation is stored conservatively and remains readable",async()=>{
 const {db,ledger}=fixture();
 try{
  const first=await ledger.createIntent({
   intentId:"precision-first",proposal:proposal("BTC-USDT-SWAP",5.123456789,"cl-precision-first","algo-precision-first"),
   riskDecision:risk(),now,expiresAt:now+60000
  });
  const stored=ledger.getIntent("precision-first");
  assert.equal(stored.notional_usdt,5.12345679);
  assert.equal(stored.reserved_notional_usdt,5.12345679);
  const second=await ledger.createIntent({
   intentId:"precision-second",proposal:proposal("ETH-USDT-SWAP",5.123456789,"cl-precision-second","algo-precision-second"),
   riskDecision:risk(),now,expiresAt:now+60000
  });
  assert.equal(second.state,S.AWAITING_APPROVAL);
  assert.equal(ledger.getIntent("precision-second").reserved_notional_usdt,5.12345679);
  assert.equal(first.state,S.AWAITING_APPROVAL);
 }finally{db.close();}
});

test("high-precision approved notional survives submission and terminal reconciliation",async()=>{
 const {db,ledger,authority}=fixture();
 try{
  const p=proposal("BTC-USDT-SWAP",5.123456789,"cl-precision-life","algo-precision-life");
  const created=await ledger.createIntent({intentId:"precision-life",proposal:p,riskDecision:risk(),now,expiresAt:now+60000});
  ledger.approveIntent({intentId:"precision-life",fingerprint:created.fingerprint,confirmationPhrase:"APPROVE precision-life",reviewer:"reviewer",authority,now});
  const claim=ledger.claimSubmission({intentId:"precision-life",fingerprint:created.fingerprint,reconciledState:{
   observedAt:now,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,openPositions:[],openOrders:[],equityUsdt:50
  },policy,now});
  assert.equal(claim.claimed,true);
  ledger.recordSubmissionOutcome({intentId:"precision-life",outcome:"ACKNOWLEDGED",exchangeOrderId:"exchange-precision-life",now});
  const reconciled=ledger.recordReconciliation({intentId:"precision-life",now:now+1000,observation:{
   verified:true,state:"FILLED",clOrdId:"cl-precision-life",observedAt:now+1000,exchangeOrderUpdatedAt:now+1000,accountSnapshotAt:now+1000,
   filledSize:"1",remainingSize:"0",cumulativeFilledNotionalUsdt:5.12345679,remainingOrderNotionalUsdt:0,
   positionNotionalUsdt:5.12345679,reconciledFilledNotionalUsdt:5.12345679,
   positionReconciled:true,protectionVerified:true,parentTerminal:true
  }});
  assert.equal(reconciled.state,"FILLED");
  assert.equal(ledger.getIntent("precision-life").reserved_notional_usdt,0);
 }finally{db.close();}
});


test("legacy approved intents retain fingerprint and conservatively derive missing exact loss units",async()=>{
 const {db,ledger,authority}=fixture();
 try{
  const {result}=await prepared(ledger);
  ledger.approveIntent({intentId:"intent-1",fingerprint:result.fingerprint,confirmationPhrase:"APPROVE intent-1",reviewer:"reviewer",authority,now});
  const stored=JSON.parse(db.prepare("SELECT proposal_json FROM okx_live_execution_intents WHERE intent_id=?").get("intent-1").proposal_json);
  delete stored.modeledLossUnits;
  db.prepare("UPDATE okx_live_execution_intents SET proposal_json=? WHERE intent_id=?").run(JSON.stringify(stored),"intent-1");
  const claim=ledger.claimSubmission({intentId:"intent-1",fingerprint:result.fingerprint,
   reconciledState:{observedAt:now,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,openPositions:[],openOrders:[],equityUsdt:50},policy,now});
  assert.equal(claim.claimed,true);
  assert.equal(claim.state,S.SUBMITTING);
  assert.equal(ledger.getIntent("intent-1").fingerprint,result.fingerprint);
 }finally{db.close();}
});


function seedRiskMetricsLedger(db,details,{occurredAt=now-2000,baselineAt=now-5000,snapshotAt=now-1000,equityUsdt=50}={}){
 const scope="live-account-scope-1",updated=now-1000;
 const keys=["okx_live_fills:BTC-USDT-SWAP","okx_live_fills:ETH-USDT-SWAP","okx_live_funding:BTC-USDT-SWAP","okx_live_funding:ETH-USDT-SWAP"];
 for(const key of keys){
  db.prepare("INSERT INTO okx_live_strategy_import_streams(scope_id,stream_key,cursor_bill_id,complete,updated_at,pages_committed,rows_committed,baseline_high_water_bill_id) VALUES(?,?,?,1,?,1,1,?)").run(scope,key,"100",updated,"100");
  db.prepare("INSERT INTO okx_live_incremental_refresh_state(scope_id,stream_key,last_successful_high_water_bill_id,target_high_water_bill_id,in_progress_after_bill_id,cycle_max_bill_id,status,cycle_started_at,updated_at,pages_committed,rows_committed) VALUES(?,?,?,?,NULL,?,'COMPLETE',?,?,1,1)").run(scope,key,"100","100","100",updated,updated);
 }
 db.prepare("INSERT INTO okx_live_strategy_equity_baseline(scope_id,baseline_id,occurred_at,equity_usdt,source,source_ref) VALUES(?,?,?,?,?,?)").run(scope,"baseline-risk-metrics",baselineAt,equityUsdt,"OKX_LIVE_PRIVATE_READ","baseline-risk-metrics");
 const equityDetails=JSON.stringify({currency:"USDT",accountingField:"balData.USDT.eq",totalEqIgnored:true,accountSnapshotTimestamp:snapshotAt,observedAt:snapshotAt});
 db.prepare("INSERT INTO okx_live_strategy_risk_events(event_id,scope_id,event_type,occurred_at,pnl_usdt,equity_usdt,source,source_ref,details_json) VALUES(?,?,'equity_snapshot',?,NULL,?,?,?,?)").run("equity-snapshot-risk-metrics",scope,snapshotAt,equityUsdt,"okx_live_account_position_risk","snapshot-risk-metrics",equityDetails);
 db.prepare("INSERT INTO okx_live_strategy_risk_events(event_id,scope_id,event_type,occurred_at,pnl_usdt,equity_usdt,source,source_ref,details_json) VALUES(?,?,'realized_pnl',?, ?,NULL,?,?,?)").run("historical-fill-risk-metrics",scope,occurredAt,-0.5,"okx_live_fills","BTC-USDT-SWAP:100",JSON.stringify(details));
}

test("risk metrics fail closed on liquidation and ADL fills already persisted below a completed import cursor",()=>{
 const cases=[
  {details:{instrumentId:"BTC-USDT-SWAP",tradeId:"trade-100",subtype:"100"}},
  {details:{instrumentId:"BTC-USDT-SWAP",tradeId:"trade-125",subtype:"125"}},
  {details:{instrumentId:"BTC-USDT-SWAP",tradeId:"-1",subtype:"5"}},
  // Monday liquidation predates Tuesday's first equity baseline but remains inside the weekly loss window.
  {details:{instrumentId:"BTC-USDT-SWAP",tradeId:"trade-100",subtype:"100"},occurredAt:now-5000,baselineAt:now-1000,snapshotAt:now-500}
 ];
 for(const item of cases){
  const {db,ledger}=fixture();
  try{
   seedRiskMetricsLedger(db,item.details,item);
   assert.throws(()=>ledger.getRiskMetrics({now,dayStart:now-10000,weekStart:now-20000}),/STRATEGY_LIQUIDATION_RECONCILIATION_REQUIRED/);
  }finally{db.close();}
 }
});

test("orders equity drawdown by exchange timestamp and rejects delayed older snapshots",()=>{
 const {db,ledger}=fixture();
 try{
  seedRiskMetricsLedger(db,{instrumentId:"BTC-USDT-SWAP",tradeId:"trade-100",subtype:"5"},{equityUsdt:100});
  const addSnapshot=(eventId,exchangeAt,observedAt,equity)=>{
   const details=JSON.stringify({currency:"USDT",accountingField:"balData.USDT.eq",totalEqIgnored:true,accountSnapshotTimestamp:exchangeAt,observedAt});
   db.prepare("INSERT INTO okx_live_strategy_risk_events(event_id,scope_id,event_type,occurred_at,pnl_usdt,equity_usdt,source,source_ref,details_json) VALUES(?,?,'equity_snapshot',?,NULL,?,?,?,?)").run(eventId,"live-account-scope-1",observedAt,equity,"okx_live_account_position_risk",String(exchangeAt)+":"+String(observedAt),details);
  };
  addSnapshot("equity-newer",now-500,now-400,110);
  addSnapshot("equity-delayed-older",now-700,now-300,100);
  const metrics=ledger.getRiskMetrics({now,dayStart:now-10000,weekStart:now-20000,initialEquityUsdt:100});
  assert.equal(metrics.strategyDrawdownUsdt,0);
  assert.equal(metrics.currentDrawdownUsdt,0);
  assert.equal(metrics.currentEquityUsdt,110);
  assert.equal(metrics.equitySnapshotAt,now-400);
  assert.equal(ledger.getLatestEquitySnapshotAt(),now-400);
  assert.throws(()=>ledger.appendEquitySnapshot({eventId:"equity-too-old",occurredAt:now-200,equityUsdt:99,sourceRef:String(now-800)+":"+String(now-200),details:{currency:"USDT",accountingField:"balData.USDT.eq",totalEqIgnored:true,accountSnapshotTimestamp:now-800,observedAt:now-200}}),/STRATEGY_EQUITY_SNAPSHOT_OUT_OF_ORDER/);
 }finally{db.close();}
});

test("accepts OKX baseline fractional precision within one micro USDT",()=>{
 const {db,ledger}=fixture();
 try{
  const baseline=100.00000089666489;
  seedRiskMetricsLedger(db,{instrumentId:"BTC-USDT-SWAP",tradeId:"trade-100",subtype:"5"},{equityUsdt:baseline});
  const metrics=ledger.getRiskMetrics({now,dayStart:now-10000,weekStart:now-20000,initialEquityUsdt:100});
  assert.equal(metrics.initialEquityUsdt,baseline);
 }finally{db.close();}
});

test("rejects a Live baseline more than one micro USDT away from approved capital",()=>{
 const {db,ledger}=fixture();
 try{
  seedRiskMetricsLedger(db,{instrumentId:"BTC-USDT-SWAP",tradeId:"trade-100",subtype:"5"},{equityUsdt:100.000002});
  assert.throws(()=>ledger.getRiskMetrics({now,dayStart:now-10000,weekStart:now-20000,initialEquityUsdt:100}),/STRATEGY_RISK_POLICY_MISMATCH/);
 }finally{db.close();}
});

test("risk metrics remain available for previously imported ordinary fills",()=>{
 const {db,ledger}=fixture();
 try{
  seedRiskMetricsLedger(db,{instrumentId:"BTC-USDT-SWAP",tradeId:"trade-100",subtype:"5"});
  const metrics=ledger.getRiskMetrics({now,dayStart:now-10000,weekStart:now-20000});
  assert.equal(metrics.dailyRealizedLossUsdt,0.5);
  assert.equal(metrics.weeklyRealizedLossUsdt,0.5);
 }finally{db.close();}
});


test("risk metrics ignore liquidation records outside the baseline and all applicable loss windows",()=>{
 const {db,ledger}=fixture();
 try{
  seedRiskMetricsLedger(db,{instrumentId:"BTC-USDT-SWAP",tradeId:"trade-100",subtype:"100"},{occurredAt:now-30000,baselineAt:now-25000,snapshotAt:now-1000});
  const metrics=ledger.getRiskMetrics({now,dayStart:now-10000,weekStart:now-20000});
  assert.equal(metrics.dailyRealizedLossUsdt,0);
  assert.equal(metrics.weeklyRealizedLossUsdt,0);
 }finally{db.close();}
});


test("cancellation verification consumes the actual flat observation produced by the Live OCO reconciler",async()=>{
 const {db,ledger,authority}=fixture();
 try{
  const {result,p}=await submittedForCancellation(ledger,authority);
  const snapshots=cancellationSnapshots(p);
  const claim=ledger.claimCancellation({intentId:result.intentId,fingerprint:result.fingerprint,...snapshots,now});
  ledger.recordCancellationOutcome({intentId:result.intentId,operationId:claim.operationId,outcome:"ACKNOWLEDGED",now:now+1000});

  const reconcilerProposal={
   mode:"live",product:"SWAP",positionMode:"net_mode",instrumentId:p.instrumentId,
   direction:"long",side:"long",clientOrderId:p.clientOrderId,algoClientOrderId:p.algoClientOrderId,
   contractValue:p.contractValue,sz:p.sz,px:p.px,tpTriggerPx:p.tpTriggerPx,slTriggerPx:p.slTriggerPx
  };
  const parent={
   instId:p.instrumentId,clOrdId:p.clientOrderId,ordId:"123456",side:"buy",posSide:"net",
   tdMode:"isolated",ordType:"limit",attachAlgoClOrdId:p.algoClientOrderId,
   sz:p.sz,px:p.px,accFillSz:"1",avgPx:p.px,state:"filled",
   cTime:String(now-4000),uTime:String(now-3000)
  };
  const algo={
   algoId:"algo-123",instType:"SWAP",instId:p.instrumentId,ordType:"oco",
   algoClOrdId:p.algoClientOrderId,state:"effective",actualSide:"tp",ordIdList:["234567"],
   cTime:String(now-3500),uTime:String(now-1500),side:"sell",posSide:"net",tdMode:"isolated",
   sz:p.sz,tpTriggerPx:p.tpTriggerPx,slTriggerPx:p.slTriggerPx,
   tpTriggerPxType:"mark",slTriggerPxType:"mark",tpOrdPx:"-1",slOrdPx:"-1"
  };
  const child={
   instId:p.instrumentId,ordId:"234567",clOrdId:"childClient1",algoId:"algo-123",
   algoClOrdId:p.algoClientOrderId,source:"7",ordType:"market",isTpLimit:"false",
   cTime:String(now-2000),uTime:String(now-1000),state:"filled",side:"sell",tdMode:"isolated",
   posSide:"net",sz:p.sz,accFillSz:"1"
  };
  const fillRows=[
   {instType:"SWAP",instId:p.instrumentId,billId:"9002",tradeId:"child-trade-1",ordId:"234567",
    clOrdId:"childClient1",side:"sell",posSide:"net",fillSz:"1",fillPx:p.px,ts:String(now-1200)},
   {instType:"SWAP",instId:p.instrumentId,billId:"9001",tradeId:"parent-trade-1",ordId:"123456",
    clOrdId:p.clientOrderId,side:"buy",posSide:"net",fillSz:"1",fillPx:p.px,ts:String(now-2800)}
  ];
  const accountClient={
   async getOrderByClientId(instId,clOrdId){
    assert.equal(instId,p.instrumentId);assert.equal(clOrdId,p.clientOrderId);
    return {mode:"live",readOnly:true,source:"OKX_LIVE_PRIVATE_READ",data:[parent]};
   },
   async getAlgoOrderByClientId(id){
    assert.equal(id,p.algoClientOrderId);
    return {mode:"live",readOnly:true,source:"OKX_LIVE_PRIVATE_READ",data:[algo]};
   },
   async getOrderById(instId,ordId){
    assert.equal(instId,p.instrumentId);assert.equal(ordId,"234567");
    return {mode:"live",readOnly:true,source:"OKX_LIVE_PRIVATE_READ",data:[child]};
   },
   async getFillsHistory({instId,limit}){
    assert.equal(instId,p.instrumentId);assert.equal(limit,100);
    return {mode:"live",readOnly:true,source:"OKX_LIVE_PRIVATE_READ",data:fillRows};
   }
  };
  const reconciler=createOkxLiveOrderReconciler({
   mode:"live",accountClient,ledger,clock:()=>now,maxSnapshotAgeMs:5000,
   getRiskState:async()=>({mode:"live",readOnly:true,source:"OKX_LIVE_RECONCILIATION",
    accountSnapshotTimestamp:now-500,openPositions:[],positionRisk:[]})
  });
  const reconciled=await reconciler.reconcileIntent(result.intentId);
  assert.equal(reconciled.status,"RECONCILED");
  assert.equal(reconciled.observation.state,"FILLED");
  assert.equal(reconciled.observation.ocoChildAttribution.residualContracts,"0");
  assert.equal(reconciled.observation.positionReconciled,true);
  assert.equal(reconciled.observation.positionNotionalUsdt,0);
  assert.equal(reconciled.observation.protectionVerified,false);

  const verified=ledger.recordCancellationVerification({
   intentId:result.intentId,operationId:claim.operationId,
   observation:reconciled.observation,now:now+1
  });
  assert.equal(verified.status,"VERIFIED_TERMINAL");
  assert.equal(verified.terminalState,"FILLED");
 }finally{db.close();}
});
