import test from "node:test";
import assert from "node:assert/strict";
import { applyOkxRealizedFundingToTrade } from "../src/okx-demo-realized-funding.js";

const eventTime=1800000000000;
const spec={instrumentId:"BTC-USDT-SWAP",ctType:"linear",settleCcy:"USDT",baseCcy:"BTC",ctVal:"0.01",ctValCcy:"BTC",lotSz:"1",minSz:"1"};
function context({rate="0.001",mark="61000",complete=true,events=true,contracts=2}={}){
 return {
  fundingHistory:{code:"0",source:"OKX_PUBLIC_REST",authenticated:false,instrumentId:spec.instrumentId,complete,
   data:events?[{instId:spec.instrumentId,fundingTime:String(eventTime),realizedRate:rate}]:[]},
  markPriceHistory:{code:"0",source:"OKX_PUBLIC_REST",authenticated:false,instrumentId:spec.instrumentId,bar:"1H",
   data:[ [String(eventTime),mark,"62000","60000",mark,"1"] ]},
  contractSpec:spec,contracts,coverageStartTs:eventTime-3600000,coverageEndTs:eventTime+3600000
 };
}
const trade={instrumentId:spec.instrumentId,side:"long",entryTimestamp:eventTime-3600000,
 exitTimestamp:eventTime+3600000,entryPrice:60000,netReturnPct:0.5};

test("charges a long position using realized rate and exact settlement mark open",()=>{
 const result=applyOkxRealizedFundingToTrade(trade,context({rate:"0.001",mark:"61000"}));
 assert.equal(result.fundingEventsApplied,1);
 assert.equal(result.fundingCashflowUsdt,-1.22);
 assert.equal(result.fundingPaidUsdt,1.22);
 assert.equal(result.fundingReceivedUsdt,0);
 assert.ok(Math.abs(result.fundingReturnPct-(-1.22/1200*100))<1e-12);
 assert.ok(Math.abs(result.netReturnPct-(0.5-1.22/1200*100))<1e-12);
});

test("credits a short position when realized funding is positive and charges it when negative",()=>{
 const short={...trade,side:"short"};
 const received=applyOkxRealizedFundingToTrade(short,context({rate:"0.001"}));
 assert.equal(received.fundingCashflowUsdt,1.22);
 assert.equal(received.fundingReceivedUsdt,1.22);
 const paid=applyOkxRealizedFundingToTrade(short,context({rate:"-0.001"}));
 assert.equal(paid.fundingCashflowUsdt,-1.22);
 assert.equal(paid.fundingPaidUsdt,1.22);
});

test("reports gross paid and received funding separately before netting",()=>{
 const mixed=context();
 mixed.fundingHistory.data=[
  {instId:spec.instrumentId,fundingTime:String(eventTime),realizedRate:"0.0005"},
  {instId:spec.instrumentId,fundingTime:String(eventTime+3600000),realizedRate:"-0.0005"}
 ];
 mixed.markPriceHistory.data=[
  [String(eventTime),"61000","62000","60000","61000","1"],
  [String(eventTime+3600000),"61000","62000","60000","61000","1"]
 ];
 const result=applyOkxRealizedFundingToTrade({...trade,exitTimestamp:eventTime+2*3600000},{...mixed,coverageEndTs:eventTime+2*3600000});
 assert.ok(Math.abs(result.fundingCashflowUsdt)<1e-12);
 assert.ok(Math.abs(result.fundingPaidUsdt-0.61)<1e-12);
 assert.ok(Math.abs(result.fundingReceivedUsdt-0.61)<1e-12);
});

test("accepts a same-candle intrabar exit away from a funding settlement",()=>{
 const same={...trade,entryTimestamp:eventTime,exitTimestamp:eventTime};
 const noEvents=context({events:false});noEvents.coverageStartTs=eventTime;noEvents.coverageEndTs=eventTime;
 assert.equal(applyOkxRealizedFundingToTrade(same,noEvents).fundingEventsApplied,0);
});

test("accepts OKX SWAP metadata when baseCcy is empty but ctValCcy is authoritative",()=>{
 const blankBase=context({events:false});blankBase.contractSpec={...spec,baseCcy:""};
 assert.equal(applyOkxRealizedFundingToTrade(trade,blankBase).fundingEventsApplied,0);
 const wrongValueCurrency=context({events:false});wrongValueCurrency.contractSpec={...spec,ctValCcy:"USDT"};
 assert.throws(()=>applyOkxRealizedFundingToTrade(trade,wrongValueCurrency),/FUNDING_CONTRACT_SPEC_INVALID/);
});

test("does not invent funding when there is no settlement inside the holding interval",()=>{
 const result=applyOkxRealizedFundingToTrade(trade,context({events:false}));
 assert.equal(result.fundingEventsApplied,0);
 assert.equal(result.fundingCashflowUsdt,0);
 assert.equal(result.netReturnPct,trade.netReturnPct);
});

test("fails closed on incomplete coverage, missing exact mark, or boundary ambiguity",()=>{
 assert.throws(()=>applyOkxRealizedFundingToTrade(trade,context({complete:false})),/FUNDING_HISTORY_COVERAGE_INCOMPLETE/);
 const missingMark=context();missingMark.markPriceHistory.data=[];
 assert.throws(()=>applyOkxRealizedFundingToTrade(trade,missingMark),/FUNDING_SETTLEMENT_MARK_PRICE_MISSING/);
 const boundary={...trade,entryTimestamp:eventTime};
 assert.throws(()=>applyOkxRealizedFundingToTrade(boundary,context()),/FUNDING_SETTLEMENT_BOUNDARY_AMBIGUOUS/);
});

test("rejects untrusted funding, unsupported contract specs and unconfirmed mark candles",()=>{
 const untrusted=context();untrusted.fundingHistory.source="caller";
 assert.throws(()=>applyOkxRealizedFundingToTrade(trade,untrusted),/TRUSTED_FUNDING_HISTORY_REQUIRED/);
 const inverse=context();inverse.contractSpec={...spec,ctType:"inverse"};
 assert.throws(()=>applyOkxRealizedFundingToTrade(trade,inverse),/FUNDING_CONTRACT_SPEC_INVALID/);
 const unconfirmed=context();unconfirmed.markPriceHistory.data[0][5]="0";
 assert.throws(()=>applyOkxRealizedFundingToTrade(trade,unconfirmed),/MARK_PRICE_HISTORY_ROW_INVALID/);
});
