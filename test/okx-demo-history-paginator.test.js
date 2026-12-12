import test from "node:test";
import assert from "node:assert/strict";
import { collectOkxDemoHistoryPages } from "../src/okx-demo-history-paginator.js";

const instId="BTC-USDT-SWAP";
const row=billId=>({instId,billId});

test("follows billId cursor until a short terminal page",async()=>{
  const calls=[];
  const pages=[
    [row("9003"),row("9002")],
    [row("9001")]
  ];
  const result=await collectOkxDemoHistoryPages({
    instId,limit:2,maxPages:3,
    fetchPage:async query=>{calls.push(query);return pages[calls.length-1]??[];}
  });
  assert.equal(result.complete,true);
  assert.equal(result.pagesFetched,2);
  assert.deepEqual(calls.map(x=>x.after??null),[null,"9002"]);
  assert.deepEqual(result.records.map(x=>x.billId),["9003","9002","9001"]);
});

test("marks page-limit exhaustion incomplete instead of claiming completeness",async()=>{
  const result=await collectOkxDemoHistoryPages({
    instId,limit:1,maxPages:1,fetchPage:async()=>[row("9003")]
  });
  assert.equal(result.complete,false);
  assert.equal(result.nextAfter,"9003");
});

test("rejects repeated bill IDs across pages",async()=>{
  let page=0;
  await assert.rejects(()=>collectOkxDemoHistoryPages({
    instId,limit:1,maxPages:3,
    fetchPage:async()=>++page===1?[row("9003")]:[row("9003")]
  }),/HISTORY_PAGINATION_DUPLICATE_BILL|HISTORY_CURSOR_DID_NOT_ADVANCE/);
});

test("rejects a page that is not strictly newest first",async()=>{
  await assert.rejects(()=>collectOkxDemoHistoryPages({
    instId,limit:2,fetchPage:async()=>[row("9002"),row("9003")]
  }),/HISTORY_PAGE_NOT_NEWEST_FIRST/);
});

test("an empty first page is a complete empty history",async()=>{
  const result=await collectOkxDemoHistoryPages({
    instId,fetchPage:async()=>[]
  });
  assert.equal(result.complete,true);
  assert.equal(result.pagesFetched,1);
  assert.equal(result.records.length,0);
});
