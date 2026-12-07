function fail(code){throw new Error(code);}
const validScope=value=>typeof value==="string"&&value.trim().length>0&&value.length<=128;

/** Stable, non-secret singleton key: one SQLite database per Demo account/risk scope. */
export function okxDemoExecutionObjectName(scopeId){
 if(!validScope(scopeId))fail("INVALID_EXECUTION_SCOPE");
 return "okx-demo-execution-v1:"+scopeId;
}

/** All callers for the same configured scope resolve to the same DO instance. */
export function getOkxDemoExecutionLedgerStub(env,scopeId=env?.OKX_DEMO_EXECUTION_ENABLED==="true"?env?.OKX_DEMO_EXECUTION_SCOPE_ID:env?.OKX_DEMO_OAUTH_SCOPE_ID){
 const namespace=env?.OKX_DEMO_EXECUTION_LEDGER;
 if(!validScope(scopeId)||!namespace||typeof namespace.idFromName!=="function"||typeof namespace.get!=="function"){
  fail("EXECUTION_LEDGER_BINDING_REQUIRED");
 }
 return namespace.get(namespace.idFromName(okxDemoExecutionObjectName(scopeId)));
}
