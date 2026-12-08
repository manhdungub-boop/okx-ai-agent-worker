import test from "node:test";
import assert from "node:assert/strict";
import {runOkxDemoStrategyScan,handleOkxDemoStrategyScanRequest} from "../src/okx-demo-strategy-scan.js";

const now=1800000000000;
const ids=["BTC-USDT-SWAP","ETH-USDT-SWAP"];
function instrument(instId){return {instType:"SWAP",instId,settleCcy:"USDT",ctType:"linear",state:"live",ctVal:"0.01",ctValCcy:"BTC",lotSz:"1",minSz:"1",tickSz:"0.1"};}
function response(data){return new Response(JSON.stringify({code:"0",msg:"",data}),{status:200,headers:{"content-type":"application/json"}});}
function mockFetch(calls){
 return async(url,init)=>{
  calls.push({url:String(url),init});
  const u=new URL(url),id=u.searchParams.get("instId");
  if(u.pathname.endsWith("/public/instruments"))return response([instrument(id)]);
  if(u.pathname.endsWith("/market/ticker"))return response([{instId:id,last:"50000",bidPx:"49999",askPx:"50001",ts:String(now-1000)}]);
  if(u.pathname.endsWith("/public/mark-price"))return response([{instId:id,markPx:"50000",ts:String(now-1000)}]);
  if(u.pathname.endsWith("/public/funding-rate"))return response([{instId:id,fundingRate:"0.0001",nextFundingTime:String(now+3600000)}]);
  if(u.pathname.endsWith("/market/candles")){
   const rows=Array.from({length:50},(_,i)=>{
    const close=50000+i*10,ts=String(now-300000*(50-i));
    return [ts,String(close-5),String(close+10),String(close-10),String(close),"100","1","1","1"];
   });
   return response(rows);
  }
  throw new Error("UNEXPECTED_PUBLIC_ENDPOINT");
 };
}

test("public strategy scan works while Demo execution remains disabled and sends only GETs",async()=>{
 const calls=[];
 const result=await runOkxDemoStrategyScan(mockFetch(calls),()=>now);
 assert.equal(result.mode,"demo");
 assert.equal(result.readOnly,true);
 assert.equal(result.ordersSubmitted,false);
 assert.equal(result.executionEnabled,false);
 assert.equal(result.results.length,2);
 assert.deepEqual(result.results.map(x=>x.instrumentId),ids);
 assert.ok(calls.length>0);
 assert.ok(calls.every(x=>x.init.method==="GET"));
 assert.ok(calls.every(x=>!x.init.headers?.["OK-ACCESS-KEY"]));
});


test("read-only strategy scan HTTP handler exposes only GET, returns no-store JSON, and caches successful results",async()=>{
 const calls=[];
 const request=new Request("https://preview.example.test/api/demo/strategy/scan");
 const response=await handleOxDemoStrategyScanRequest(request,mockFetch(calls),()=>now);
 assert.equal(response.status,200);
 assert.equal(response.headers.get("cache-control"),"no-store, max-age=0");
 const body=await response.json();
 assert.equal(body.ordersSubmitted,false);
 assert.equal(body.executionEnabled,false);
 assert.equal(body.results.length,2);
 const callCount=calls.length;
 const cached=await handleOxDemoStrategyScanRequest(
  request,async()=>{throw new Error("cached scan must not call upstream");},()=>now+1000
 );
 assert.equal(cached.status,200);
 assert.equal(calls.length,callCount);
 assert.equal(await handleOxDemoStrategyScanRequest(
  new Request("https://preview.example.test/api/demo/strategy/scan",{method:"POST"}),mockFetch([]),()=>now
 ),null);
 assert.equal(await handleSћ[[ФЭ]YЮTШШ[”™\]Y\Э
€™]И™\]Y\Э
љО‹ЛЬ™]љY]Л™^[\Kќ\ЭШ\KЩ[[ЛЫЭ\€ЉK[ШЪС™]Ъ
ЧJK

OO››ЭВ€
Kќ[
NВџJNВ‚ќ\Э
њ™XY[Ы›HЭ]YЮHШШ[€[™\€Y\И\Э™X[H]Z[И[™ШXЪ\И[њЪY[ќ™]ЫЬљИZ[\™\И‹\Ю[К
OOћВ€]Ш[ПLВ€ЫЫњЭ™\]Y\Э[™]И™\]Y\Э
љО‹ЛЬ™]љY]Л™^[\Kќ\ЭШ\KЩ[[ЛЬЭ]YЮKЬШШ[€ЉNВ€ЫЫњЭ™\ЬЫњЩOX]ШZ][™SЪЮ[[ФЭ]YЮTШШ[”™\]Y\Э
€™\]Y\Э\Ю[К
OOћШШ[ККОЭ›ЭИ™]И\њ›ЬЉќ\Э™X[H]Z[]\Э›Э\ШШ\HЉNЯK

OO››ЭКНЊ€
NВ€\ЬЩ\ќ™\]X[
™\ЬЫњЩKњЭ]\ЛLКNВ€ЫЫњЭ›ЩOX]ШZ]™\ЬЫњЩKљњЫЫЉ
NВ€\ЬЩ\ќ™\]X[
›ЩK™\њ›Ь‹”ХђUQЦWФРРS—ХSђUђRSP“HЉNВ€\ЬЩ\ќ›X]Ъ
›ЩKњ™X\ЫЫ‹Ч“ТЦФP“PЧС‘UТСђRSQЦРKVЊNWЧJЙКNВ€\ЬЩ\ќ™\]X[
™\ЬЫњЩKљXY\њЛ™Щ]
њ™]ћKXYќ\€ЉKЊ€ЉNВ€ЫЫњЭШ[ЫЭ[ќXШ[ОВ€ЫЫњЭШXЪYX]ШZ][™SЮ[[ФЭ]YЮTШШ[”™\]Y\Э
€™\]Y\Э\Ю[К
OOћШШ[ККОЭ›ЭИ™]И\њ›ЬЉШXЪYZ[\™H]\Э›ЭШ[\Э™X[HЉNЯK

OO››ЭКНЌL€
NВ€\ЬЩ\ќ™\]X[
ШXЪYњЭ]\ЛLКNВ€\ЬЩ\ќ™\]X[
Ш[ЛШ[ЫЭ[ќ
NВџJNВ‚ќ\Э
“ТЦX›XИ™]Ъ™]љY\ИHЋHЪ]HZ[љ[][H›Э[™Y™]ћKPYќ\€[^H‹\Ю[К
OOћВ€ЫЫњЭЭXШЩ\ЬЩќ[Ш[ПVЧNВ€ЫЫњЭЭXШЩ\ЬЩќ[™]Ъ[[ШЪС™]Ъ
ЭXШЩ\ЬЩќ[Ш[КNВ€]Ш[ПLВ€ЫЫњЭ[^\ПVЧNВ€ЫЫњЭ™]ЪЪ]Ы™T]S[Z]X\Ю[К‹‹\™ЬКOOћВ€Ш[ККОВ€YЉШ[ПOOLJH™]\›€™]И™\ЬЫњЩJ”УУ‹њЭљ[™ЪYћJШЫЩN€ЌLLH‹\ЩО€њ]H[Z]‹]N–Ч_JKВ€Э]\ОЌЋKXY\њОћИЫЫќ[ќ]\HЋ€\XШ][Ы‹ЪњЫЫ€‹њ™]ћKXYќ\€Ћ€ЊџB€JNВ€™]\›€ЭXШЩ\ЬЩќ[™]Ъ
‹‹\™ЬКNВ€NВ€ЫЫњЭ™\Э[X]ШZ]ќ[“ЪЮ[[ФЭ]YЮTШШ[Љ™]ЪЪ]Ы™T]S[Z]

OO››ЭЛ\Ю[И\ПO™[^\Лњ\Ъ
\КJNВ€\ЬЩ\ќ™\]X[
™\Э[њ™XYЫ›KќYJNВ€\ЬЩ\ќ™\]X[
™\Э[›Ь™\њФЭX›Z]Y[ЩJNВ€\ЬЩ\ќ™\]X[
™\Э[™^XЭ][Ы‘[X›Y[ЩJNВ€\ЬЩ\ќ™Y\\]X[
[^\ЛМLJNВ€\ЬЩ\ќ›ЪКШ[ПњЭXШЩ\ЬЩќ[Ш[Л›[™Э
NВ€\ЬЩ\ќ›ЪКЭXШЩ\ЬЩќ[Ш[Л›[™ЭЊ
NВџJNВ‚ќ\Э
“ТЦX›XИ™]Ъ\Щ\И›Э[™Y^Ы™[ќX[XЪЫЩ™€›Ь€™\X]YЋH™\ЬЫњЩ\И‹\Ю[К
OOћВ€ЫЫњЭЭXШЩ\ЬЩќ[Ш[ПVЧNВ€ЫЫњЭЭXШЩ\ЬЩќ[™]Ъ[[ШЪС™]Ъ
ЭXШЩ\ЬЩќ[Ш[КNВ€]\™Щ]\›[ќ[В€]\™Щ]Ш[ПLВ€ЫЫњЭ[^\ПVЧNВ€ЫЫњЭ™]ЪЪ]ЫФ]S[Z]ПX\Ю[К\›‹‹\™ЬКOOћВ€ЫЫњЭЭ\њ™[ќ\›TЭљ[™К\›
NВ€YЉ\™Щ]\›OO[ќ[
H\™Щ]\›XЭ\њ™[ќ\›В€YЉЭ\њ™[ќ\›OO]\™Щ]\›	‰€\™Щ]Ш[ПЉ^В€\™Щ]Ш[ККОВ€™]\›€™]И™\ЬЫњЩJ”УУ‹њЭљ[™ЪYћJШЫЩN€ЌLLH‹\ЩО€њ]H[Z]‹]N–Ч_JKВ€Э]\ОЌЋKXY\њОћИЫЫќ[ќ]\HЋ€\XШ][Ы‹ЪњЫЫ€џB€JNВ€B€™]\›€ЭXШЩ\ЬЩќ[™]Ъ
‹‹\™ЬКNВ€NВ€ЫЫњЭ™\Э[X]ШZ]ќ[“ЪЮ[[ФЭ]YЮTШШ[Љ™]ЪЪ]ЫФ]S[Z]Л

OO››ЭЛ\Ю[И\ПO™[^\Лњ\Ъ
\КJNВ€\ЬЩ\ќ™\]X[
™\Э[њ™XYЫ›KќYJNВ€\ЬЩ\ќ™\]X[
™\Э[›Ь™\њФЭX›Z]Y[ЩJNВ€\ЬЩ\ќ™\]X[
™\Э[™^XЭ][Ы‘[X›Y[ЩJNВ€\ЬЩ\ќ™\]X[
\™Щ]Ш[ЛЉNВ€\ЬЩ\ќ™Y\\]X[
[^\ЛМLЊJNВ€\ЬЩ\ќ›ЪКЭXШЩ\ЬЩќ[Ш[Л›[™ЭЊ
NВџJNВ‚ќ\Э
“ТЦЋH\И™\ЬќYШY™[H[™ЫЫЫYЭЫ€›Ь€љ]™HЩXЫЫ™И‹\Ю[К
OOћВ€]Ш[ПLВ€ЫЫњЭ™\]Y\Э[™]И™\]Y\Э
љО‹ЛЬ™]љY]Л™^[\Kќ\ЭШ\KЩ[[ЛЬЭ]YЮKЬШШ[€ЉNВ€ЫЫњЭ™\ЬЫњЩOX]ШZ][™SЪЮ[[ФЭ]YЮTШШ[”™\]Y\Э
€™\]Y\Э\Ю[К
OOћШШ[ККОЬ™]\›€™]И™\ЬЫњЩJ”УУ‹њЭљ[™ЪYћJШЫЩN€ЌLLH‹\ЩО€њ]H[Z]‹]N–Ч_JKВ€Э]\ОЌЋKXY\њОћИЫЫќ[ќ]\HЋ€\XШ][Ы‹ЪњЫЫ€‹њ™]ћKXYќ\€Ћ€ЊџB€JNЯK

OO››ЭКОL€
NВ€\ЬЩ\ќ™\]X[
™\ЬЫњЩKњЭ]\ЛLКNВ€ЫЫњЭ›ЩOX]ШZ]™\ЬЫњЩKљњЫЫЉ
NВ€\ЬЩ\ќ™\]X[
›ЩK™\њ›Ь‹”ХђUQЦWФРРS—ХSђUђRSP“HЉNВ€\ЬЩ\ќ›X]Ъ
›ЩKњ™X\ЫЫ‹Ч“ТЦФP“PЧТФХUTЧНЋWЦРKVЊNWЧJЙКNВ€\ЬЩ\ќ™\]X[
™\ЬЫњЩKљXY\њЛ™Щ]
њ™]ћKXYќ\€ЉKЌHЉNВ€ЫЫњЭШ[ЫЭ[ќXШ[ОВ€ЫЫњЭШXЪYX]ШZ][™SЮ[[ФЭ]YЮTШШ[”™\]Y\Э
€™\]Y\Э\Ю[К
OOћШШ[ККОЭ›ЭИ™]И\њ›ЬЉЌЋHЫЫЫЭЫ€]\Э›ЭШ[\Э™X[HЉNЯK

OO››ЭКМL€
NВ€\ЬЩ\ќ™\]X[
ШXЪYњЭ]\ЛLКNВ€\ЬЩ\ќ™\]X[
Ш[ЛШ[ЫЭ[ќ
NВџJNВ‚