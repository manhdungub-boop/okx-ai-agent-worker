import { createOkxDemoWebCryptoSigner } from "./okx-demo-webcrypto-signer.js";
import { createOkxDemoWorkerAccountClient } from "./okx-demo-worker-account-client.js";
import { createOkxPublicSwapClient } from "./okx-public-swap-client.js";
import { createOkxDemoPositionSnapshotProvider } from "./okx-demo-position-snapshot-provider.js";
import { createOkxDemoOrderReconciler } from "./okx-demo-order-reconciler.js";
import { runOkxDemoExecutionMonitor } from "./okx-demo-execution-monitor.js";
import { getOkxDemoExecutionLedgerStub } from "./okx-demo-execution-ledger-binding.js";

function fail(code){throw new Error(code);}

/** Scheduled Preview-only read/reconcile path. No order-write client is created. */
export async function runOkxDemoExecutionMonitorCron(env,clock=()=>Date.now(),ledgerOverride=null){
 if(env?.OKX_DEMO_MODE!=="demo")fail("DEMO_MODE_REQUIRED");
 if(!ledgerOverride&&(!env.OKX_DEMO_EXECUTION_LEDGER||!env.OKX_DEMO_EXECUTION_SCOPE_ID)) {
  return Object.freeze({status:"NOT_CONFIGURED",mode:"demo",readOnly:true,exchangeOrderWrites:false});
 }
 const now=clock();
 if(!Number.isSafeInteger(now)||now<=0)fail("INVALID_MONITOR_CLOCK");
 const ledger=ledgerOverride??getOkxDemoExecutionLedgerStub(env);
 const signer=createOkxDemoWebCryptoSigner({
  mode:"demo",readOnly:true,apiKey:env.OKX_DEMO_API_KEY,
  secretKey:env.OKX_DEMO_SECRET_KEY,passphrase:env.OKX_DEMO_PASSPHRASE,
  cryptoProvider:globalThis.crypto,clock
 });
 const accountClient=createOkxDemoWorkerAccountClient({
  mode:"demo",readOnly:true,signer,fetchImpl:globalThis.fetch,timeoutMs:5000
 });
 const publicClient=createOkxPublicSwapClient({fetchImpl:globalThis.fetch,timeoutMs:5000});
 const getRiskState=createOkxDemoPositionSnapshotProvider({
  mode:"demo",accountClient,publicClient,clock,maxAccountSnapshotAgeMs:5000,
  maxMarketDataAgeMs:30000,maxLeverage:2
 });
 const reconciler=createOkxDemoOrderReconciler({
  mode:"demo",accountClient,getRiskState,ledger,clock,maxSnapshotAgeMs:5000
 });
 return runOkxDemoExecutionMonitor({
  mode:"demo",ledger,reconciler,clock,batchSize:5,submissionTimeoutMs:15000
 });
}
