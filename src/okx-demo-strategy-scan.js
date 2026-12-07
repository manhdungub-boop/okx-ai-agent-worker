import { createOkxPublicSwapClient } from "./okx-public-swap-client.js";
import { createOkxDemoStrategyScanner } from "./okx-demo-strategy-scanner.js";

export async function runOkxDemoStrategyScan(fetchImpl=globalThis.fetch,clock=()=>Date.now()) {
  const publicClient=createOkxPublicSwapClient({fetchImpl,timeoutMs:5000});
  const scanner=createOkxDemoStrategyScanner({mode:"demo",publicClient,clock,bar:"5m",candleLimit:100});
  return scanner.scanAll();
}

export async function handleOkxDemoStrategyScanRequest(request,fetchImpl=globalThis.fetch,clock=()=>Date.now()) {
  const url=new URL(request.url);
  if(request.method!=="GET"||url.pathname!=="/api/demo/strategy/scan") return null;
  try {
    const result=await runOkxDemoStrategyScan(fetchImpl,clock);
    return new Response(JSON.stringify(result),{
      status:200,headers:{
        "content-type":"application/json; charset=utf-8",
        "cache-control":"no-store, max-age=0",
        "x-content-type-options":"nosniff"
      }
    });
  } catch {
    return new Response(JSON.stringify({error:"STRATEGY_SCAN_UNAVAILABLE"}),{
      status:503,headers:{
        "content-type":"application/json; charset=utf-8",
        "cache-control":"no-store, max-age=0",
        "x-content-type-options":"nosniff"
      }
    });
  }
}
