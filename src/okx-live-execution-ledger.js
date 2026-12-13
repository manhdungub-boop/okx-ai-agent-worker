const STATES = Object.freeze({
  AWAITING_APPROVAL: "AWAITING_APPROVAL",
  APPROVED: "APPROVED",
  SUBMITTING: "SUBMITTING",
  ACKNOWLEDGED: "ACKNOWLEDGED",
  REJECTED: "REJECTED",
  EXPIRED: "EXPIRED",
  UNKNOWN: "UNKNOWN",
  PARTIALLY_FILLED: "PARTIALLY_FILLED",
  PARTIALLY_FILLED_UNPROTECTED: "PARTIALLY_FILLED_UNPROTECTED",
  FILLED: "FILLED",
  CANCELED: "CANCELED",
  PROTECTION_FAILED: "PROTECTION_FAILED"
});
const RESERVED = Object.freeze([
  "AWAITING_APPROVAL", "APPROVED", "SUBMITTING", "UNKNOWN",
  "ACKNOWLEDGED", "PARTIALLY_FILLED", "PARTIALLY_FILLED_UNPROTECTED",
  "PROTECTION_FAILED", "FILLED", "CANCELED"
]);
const TERMINAL = new Set(["REJECTED", "FILLED", "CANCELED"]);
const text = value => typeof value === "string" && value.trim().length > 0;
const positive = value => typeof value === "number" && Number.isFinite(value) && value > 0;
const positiveOrZeroMoney = value => typeof value === "number" && Number.isFinite(value) && value >= 0;
const nonNegativeDecimalString = value => typeof value === "string" && /^(?:0|[1-9][0-9]*)(?:[.][0-9]+)?$/.test(value);
const positiveDecimalString = value => nonNegativeDecimalString(value) && /[1-9]/.test(value);
function compareDecimalStrings(a,b) {
  const parse=value=>{
    if(typeof value!=="string"||!/^(?:0|[1-9][0-9]*)(?:[.][0-9]+)?$/.test(value)) fail("INVALID_DECIMAL_STRING");
    const [whole,fraction=""]=value.split(".");
    return {units:BigInt(whole+fraction),scale:fraction.length};
  };
  const x=parse(a),y=parse(b),scale=Math.max(x.scale,y.scale);
  const left=x.units*(10n**BigInt(scale-x.scale));
  const right=y.units*(10n**BigInt(scale-y.scale));
  return left<right?-1:left>right?1:0;
}
const exactMoneyUnits = value => {
  if (typeof value !== "string" || !/^(?:0|[1-9][0-9]*)$/.test(value)) return null;
  try {
    const units = BigInt(value);
    return units > 0n && units <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(units) : null;
  } catch { return null; }
};
const scaledMoneyFraction = value => {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  const match = String(value).match(/^(\d+)(?:\.(\d*))?(?:e([+-]?\d+))?$/i);
  if (!match) return null;
  const fraction = match[2] || "";
  const shift = Number(match[3] || 0) - fraction.length + 8;
  if (!Number.isSafeInteger(shift) || Math.abs(shift) > 1000) return null;
  const digits = BigInt((match[1] + fraction).replace(/^0+(?=\d)/, ""));
  return shift >= 0
    ? { numerator: digits * (10n ** BigInt(shift)), denominator: 1n }
    : { numerator: digits, denominator: 10n ** BigInt(-shift) };
};
const boundedMoneyUnits = (value, mode) => {
  const fraction = scaledMoneyFraction(value);
  if (!fraction) return null;
  let units = fraction.numerator / fraction.denominator;
  const remainder = fraction.numerator % fraction.denominator;
  if (mode === "up" && remainder !== 0n) units += 1n;
  if (mode === "nearest") {
    const distance = remainder < fraction.denominator - remainder
      ? remainder : fraction.denominator - remainder;
    // Preserve the legacy precision guard (within 0.01 of one 1e-8 unit),
    // but compare it exactly instead of using a magnitude-scaled float epsilon.
    if (distance * 100n > fraction.denominator) return null;
    if (remainder * 2n >= fraction.denominator) units += 1n;
  }
  if (units > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(units);
};
const moneyUnits = value => boundedMoneyUnits(value, "nearest");
const moneyUnitsDown = value => boundedMoneyUnits(value, "down");
const moneyUnitsUp = value => boundedMoneyUnits(value, "up");
function subtractDecimalStrings(a,b) {
  if(!nonNegativeDecimalString(a)||!nonNegativeDecimalString(b)) fail("INVALID_DECIMAL_STRING");
  const [aw,af=""]=a.split("."),[bw,bf=""]=b.split("."),scale=Math.max(af.length,bf.length);
  const left=BigInt(aw+af)*(10n**BigInt(scale-af.length)),right=BigInt(bw+bf)*(10n**BigInt(scale-bf.length));
  if(left<right) fail("FILLED_SIZE_EXCEEDS_ORDER_SIZE");
  const units=left-right,base=10n**BigInt(scale),whole=units/base;
  const fraction=(units%base).toString().padStart(scale,"0").replace(/0+$/,"");
  return fraction?whole.toString()+"."+fraction:whole.toString();
}
const integer = value => Number.isSafeInteger(value) && value > 0;
function fail(code) { throw new Error(code); }
function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}
function rows(cursor) {
  if (!cursor || typeof cursor.toArray !== "function") fail("DO_SQL_CURSOR_INVALID");
  return cursor.toArray();
}
function canonicalize(value, seen = new Set()) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (!value || typeof value !== "object" || seen.has(value)) fail("INVALID_PROPOSAL");
  seen.add(value);
  try {
    if (Array.isArray(value)) return value.map(item => canonicalize(item, seen));
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) fail("INVALID_PROPOSAL");
    const result = {};
    for (const key of Object.keys(value).sort()) {
      if (/api.?key|secret|passphrase|signature|authorization|cookie/i.test(key)) fail("SENSITIVE_PROPOSAL_FIELD");
      const item = value[key];
      if (item === undefined || typeof item === "function" || typeof item === "symbol") fail("INVALID_PROPOSAL");
      result[key] = canonicalize(item, seen);
    }
    return result;
  } finally { seen.delete(value); }
}
async function sha256Hex(cryptoProvider, value) {
  if (!cryptoProvider?.subtle || typeof cryptoProvider.subtle.digest !== "function") fail("WEBCRYPTO_REQUIRED");
  const digest = await cryptoProvider.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Preview-only durable intent/approval/reservation ledger.
 * This class has no exchange client, signer, credentials, or network capability.
 * Instantiate one object per opaque Live account/risk scope.
 */
export class OkxLiveExecutionLedger {
  #approvalAuthority;
  #cancellationAuthority;

  constructor(ctx, { scopeId, cryptoProvider = globalThis.crypto, clock = () => Date.now(), approvalAuthority, cancellationAuthority } = {}) {
    if (!ctx?.storage?.sql?.exec || typeof ctx.storage.transactionSync !== "function") fail("DO_SQLITE_TRANSACTION_SYNC_REQUIRED");
    if (!text(scopeId) || scopeId.length > 128) fail("INVALID_EXECUTION_SCOPE");
    if (typeof clock !== "function") fail("INVALID_LEDGER_CLOCK");
    if (!approvalAuthority || typeof approvalAuthority !== "object") fail("APPROVAL_AUTHORITY_REQUIRED");
    if (!cancellationAuthority || typeof cancellationAuthority !== "object") fail("CANCELLATION_AUTHORITY_REQUIRED");
    this.ctx = ctx;
    this.scopeId = scopeId;
    this.cryptoProvider = cryptoProvider;
    this.clock = clock;
    this.#approvalAuthority = approvalAuthority;
    this.#cancellationAuthority = cancellationAuthority;
    const sql = ctx.storage.sql;
    const schema = [
      "CREATE TABLE IF NOT EXISTS okx_live_execution_intents (intent_id TEXT PRIMARY KEY, scope_id TEXT NOT NULL, fingerprint TEXT NOT NULL CHECK(length(fingerprint)=64), proposal_json TEXT NOT NULL, risk_snapshot_json TEXT NOT NULL, risk_policy_json TEXT NOT NULL, instrument_id TEXT NOT NULL, notional_usdt REAL NOT NULL CHECK(notional_usdt>0), reserved_notional_usdt REAL NOT NULL CHECK(reserved_notional_usdt>=0), client_order_id TEXT NOT NULL UNIQUE, algo_client_order_id TEXT NOT NULL UNIQUE, state TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, reviewer TEXT, approved_at INTEGER, rejected_at INTEGER, submission_claimed_at INTEGER, exchange_order_id TEXT, filled_size TEXT, protection_status TEXT NOT NULL DEFAULT 'UNVERIFIED', last_reconciled_at INTEGER, next_reconcile_at INTEGER)",
      "CREATE INDEX IF NOT EXISTS idx_okx_live_execution_scope_state ON okx_live_execution_intents(scope_id,state)",
      "CREATE TABLE IF NOT EXISTS okx_live_execution_events (event_seq INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE, intent_id TEXT NOT NULL, scope_id TEXT NOT NULL, event_type TEXT NOT NULL, occurred_at INTEGER NOT NULL, actor TEXT, fingerprint TEXT NOT NULL, details_json TEXT NOT NULL, FOREIGN KEY(intent_id) REFERENCES okx_live_execution_intents(intent_id))",
      "CREATE INDEX IF NOT EXISTS idx_okx_live_execution_events_intent ON okx_live_execution_events(intent_id,event_seq)",
      "CREATE TABLE IF NOT EXISTS okx_live_execution_reconciliations (observation_id TEXT PRIMARY KEY, intent_id TEXT NOT NULL, scope_id TEXT NOT NULL, observed_at INTEGER NOT NULL, state TEXT NOT NULL, fingerprint TEXT NOT NULL, observation_json TEXT NOT NULL, FOREIGN KEY(intent_id) REFERENCES okx_live_execution_intents(intent_id))",
      "CREATE TABLE IF NOT EXISTS okx_live_execution_cancel_operations (operation_id TEXT PRIMARY KEY, scope_id TEXT NOT NULL, intent_id TEXT NOT NULL, operation_type TEXT NOT NULL CHECK(operation_type IN ('PARENT_CANCEL')), status TEXT NOT NULL CHECK(status IN ('CLAIMED','ACKNOWLEDGED','UNKNOWN','VERIFIED_TERMINAL')), fingerprint TEXT NOT NULL, exchange_order_id TEXT NOT NULL, claimed_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, exchange_code TEXT, details_json TEXT NOT NULL DEFAULT '{}', UNIQUE(scope_id,intent_id,operation_type), FOREIGN KEY(intent_id) REFERENCES okx_live_execution_intents(intent_id))",
      "CREATE INDEX IF NOT EXISTS idx_okx_live_execution_reconciliations_intent ON okx_live_execution_reconciliations(intent_id,observed_at,observation_id)",
      "CREATE TRIGGER IF NOT EXISTS okx_live_execution_reconciliations_no_update BEFORE UPDATE ON okx_live_execution_reconciliations BEGIN SELECT RAISE(ABORT,'execution reconciliations are append-only'); END",
      "CREATE TRIGGER IF NOT EXISTS okx_live_execution_reconciliations_no_delete BEFORE DELETE ON okx_live_execution_reconciliations BEGIN SELECT RAISE(ABORT,'execution reconciliations are append-only'); END",
      "CREATE TRIGGER IF NOT EXISTS okx_live_execution_events_no_update BEFORE UPDATE ON okx_live_execution_events BEGIN SELECT RAISE(ABORT,'execution events are append-only'); END",
      "CREATE TRIGGER IF NOT EXISTS okx_live_execution_events_no_delete BEFORE DELETE ON okx_live_execution_events BEGIN SELECT RAISE(ABORT,'execution events are append-only'); END",
      "CREATE TABLE IF NOT EXISTS okx_live_execution_freeze (scope_id TEXT PRIMARY KEY, frozen INTEGER NOT NULL CHECK(frozen IN (0,1)), reason TEXT, updated_at INTEGER NOT NULL)",
      "CREATE TABLE IF NOT EXISTS okx_live_operator_kill_switch (scope_id TEXT PRIMARY KEY, reason TEXT NOT NULL, actor TEXT NOT NULL, activated_at INTEGER NOT NULL)",
      "CREATE TRIGGER IF NOT EXISTS okx_live_operator_kill_switch_no_update BEFORE UPDATE ON okx_live_operator_kill_switch BEGIN SELECT RAISE(ABORT,'operator kill switch is append-only'); END",
      "CREATE TRIGGER IF NOT EXISTS okx_live_operator_kill_switch_no_delete BEFORE DELETE ON okx_live_operator_kill_switch BEGIN SELECT RAISE(ABORT,'operator kill switch is append-only'); END",
      "CREATE TABLE IF NOT EXISTS okx_live_execution_freeze_owners (scope_id TEXT NOT NULL, intent_id TEXT NOT NULL, reason TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(scope_id,intent_id))",
      "CREATE TABLE IF NOT EXISTS okx_live_strategy_risk_events (event_id TEXT PRIMARY KEY, scope_id TEXT NOT NULL, event_type TEXT NOT NULL CHECK(event_type IN ('realized_pnl','equity_snapshot')), occurred_at INTEGER NOT NULL CHECK(occurred_at>=0), pnl_usdt REAL, equity_usdt REAL, source TEXT NOT NULL, source_ref TEXT NOT NULL, details_json TEXT NOT NULL DEFAULT '{}', UNIQUE(scope_id,event_type,source,source_ref), CHECK((event_type='realized_pnl' AND pnl_usdt IS NOT NULL AND equity_usdt IS NULL) OR (event_type='equity_snapshot' AND pnl_usdt IS NULL AND equity_usdt>0)))",
      "CREATE INDEX IF NOT EXISTS idx_okx_live_strategy_risk_events_time ON okx_live_strategy_risk_events(scope_id,event_type,occurred_at)",
      "CREATE TRIGGER IF NOT EXISTS okx_live_strategy_risk_events_no_update BEFORE UPDATE ON okx_live_strategy_risk_events BEGIN SELECT RAISE(ABORT,'strategy risk ledger is append-only'); END",
      "CREATE TRIGGER IF NOT EXISTS okx_live_strategy_risk_events_no_delete BEFORE DELETE ON okx_live_strategy_risk_events BEGIN SELECT RAISE(ABORT,'strategy risk ledger is append-only'); END",
      "CREATE TABLE IF NOT EXISTS okx_live_strategy_import_streams (scope_id TEXT NOT NULL, stream_key TEXT NOT NULL, cursor_bill_id TEXT, complete INTEGER NOT NULL CHECK(complete IN (0,1)), updated_at INTEGER NOT NULL, pages_committed INTEGER NOT NULL DEFAULT 0, rows_committed INTEGER NOT NULL DEFAULT 0, baseline_high_water_bill_id TEXT, PRIMARY KEY(scope_id,stream_key))",
      "CREATE TABLE IF NOT EXISTS okx_live_strategy_equity_baseline (scope_id TEXT PRIMARY KEY, baseline_id TEXT NOT NULL UNIQUE, occurred_at INTEGER NOT NULL, equity_usdt REAL NOT NULL CHECK(equity_usdt>0), source TEXT NOT NULL CHECK(source='OKX_LIVE_PRIVATE_READ'), source_ref TEXT NOT NULL)",
      "CREATE TABLE IF NOT EXISTS okx_live_strategy_import_baseline_backfill_audit (audit_id INTEGER PRIMARY KEY AUTOINCREMENT,scope_id TEXT NOT NULL,stream_key TEXT NOT NULL,previous_baseline_high_water_bill_id TEXT,recovered_baseline_high_water_bill_id TEXT NOT NULL,source_cursor_bill_id TEXT,committed_at INTEGER NOT NULL CHECK(committed_at>=0))",
      "CREATE INDEX IF NOT EXISTS idx_okx_live_baseline_backfill_audit_stream ON okx_live_strategy_import_baseline_backfill_audit(scope_id,stream_key,audit_id)",
      "CREATE TRIGGER IF NOT EXISTS okx_live_baseline_backfill_audit_no_update BEFORE UPDATE ON okx_live_strategy_import_baseline_backfill_audit BEGIN SELECT RAISE(ABORT,'baseline backfill audit is append-only'); END",
      "CREATE TRIGGER IF NOT EXISTS okx_live_baseline_backfill_audit_no_delete BEFORE DELETE ON okx_live_strategy_import_baseline_backfill_audit BEGIN SELECT RAISE(ABORT,'baseline backfill audit is append-only'); END",
      "CREATE TRIGGER IF NOT EXISTS okx_live_strategy_equity_baseline_no_update BEFORE UPDATE ON okx_live_strategy_equity_baseline BEGIN SELECT RAISE(ABORT,'strategy equity baseline is immutable'); END",
      "CREATE TRIGGER IF NOT EXISTS okx_live_strategy_equity_baseline_no_delete BEFORE DELETE ON okx_live_strategy_equity_baseline BEGIN SELECT RAISE(ABORT,'strategy equity baseline is immutable'); END"
    ];
    for (const statement of schema) sql.exec(statement);
    const importColumns=rows(sql.exec("PRAGMA table_info(okx_live_strategy_import_streams)"));
    if(!importColumns.some(column=>column.name==="baseline_high_water_bill_id")) sql.exec("ALTER TABLE okx_live_strategy_import_streams ADD COLUMN baseline_high_water_bill_id TEXT");
    sql.exec("CREATE TABLE IF NOT EXISTS okx_live_incremental_refresh_state (scope_id TEXT NOT NULL,stream_key TEXT NOT NULL,last_successful_high_water_bill_id TEXT NOT NULL,target_high_water_bill_id TEXT,in_progress_after_bill_id TEXT,cycle_max_bill_id TEXT,status TEXT NOT NULL CHECK(status IN ('RUNNING','COMPLETE','HISTORY_GAP')),cycle_started_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,pages_committed INTEGER NOT NULL DEFAULT 0,rows_committed INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(scope_id,stream_key))");
    sql.exec("CREATE TABLE IF NOT EXISTS okx_live_incremental_refresh_audit (audit_id INTEGER PRIMARY KEY AUTOINCREMENT,scope_id TEXT NOT NULL,stream_key TEXT NOT NULL,cursor_bill_id TEXT,target_high_water_bill_id TEXT NOT NULL,status TEXT NOT NULL,committed_at INTEGER NOT NULL,page_rows INTEGER NOT NULL,pages_committed INTEGER NOT NULL,rows_committed INTEGER NOT NULL)");
    sql.exec("CREATE TRIGGER IF NOT EXISTS okx_live_incremental_refresh_audit_no_update BEFORE UPDATE ON okx_live_incremental_refresh_audit BEGIN SELECT RAISE(ABORT,'incremental refresh audit is append-only'); END");
    sql.exec("CREATE TRIGGER IF NOT EXISTS okx_live_incremental_refresh_audit_no_delete BEFORE DELETE ON okx_live_incremental_refresh_audit BEGIN SELECT RAISE(ABORT,'incremental refresh audit is append-only'); END");
    // Upgrade legacy frozen scopes conservatively: preserve an owner for each
    // unresolved intent until a fresh read-only reconciliation proves it safe.
    sql.exec("INSERT OR IGNORE INTO okx_live_execution_freeze_owners(scope_id,intent_id,reason,created_at) SELECT i.scope_id,i.intent_id,'LEGACY_SCOPE_FREEZE',COALESCE(i.last_reconciled_at,i.created_at) FROM okx_live_execution_intents i JOIN okx_live_execution_freeze f ON f.scope_id=i.scope_id WHERE i.scope_id=? AND f.frozen=1 AND i.submission_claimed_at IS NOT NULL AND i.state IN (?,?,?,?,?,?,?,?,?)",
      this.scopeId,STATES.SUBMITTING,STATES.UNKNOWN,STATES.ACKNOWLEDGED,STATES.PARTIALLY_FILLED,
      STATES.PARTIALLY_FILLED_UNPROTECTED,STATES.PROTECTION_FAILED,STATES.FILLED,STATES.CANCELED,STATES.REJECTED);
    // Remove owners incorrectly backfilled for intents that never crossed the
    // durable submission boundary. Pending/rejected approvals cannot own an
    // exchange-exposure freeze unless an order submission was actually claimed.
    sql.exec("DELETE FROM okx_live_execution_freeze_owners WHERE scope_id=? AND EXISTS (SELECT 1 FROM okx_live_execution_intents i WHERE i.scope_id=okx_live_execution_freeze_owners.scope_id AND i.intent_id=okx_live_execution_freeze_owners.intent_id AND i.submission_claimed_at IS NULL AND i.state IN (?,?,?,?))",
      this.scopeId,STATES.AWAITING_APPROVAL,STATES.APPROVED,STATES.REJECTED,STATES.EXPIRED);
  }

  #tx(operation) {
    return this.ctx.storage.transactionSync(() => operation(this.ctx.storage.sql));
  }
  #event(sql, { intentId, type, now, actor = null, fingerprint, details = {} }) {
    const eventId = this.cryptoProvider?.randomUUID?.();
    if (!text(eventId)) fail("SECURE_RANDOM_UNAVAILABLE");
    const json = JSON.stringify(details);
    if (new TextEncoder().encode(json).byteLength > 4096) fail("EVENT_DETAILS_TOO_LARGE");
    sql.exec("INSERT INTO okx_live_execution_events (event_id,intent_id,scope_id,event_type,occurred_at,actor,fingerprint,details_json) VALUES (?,?,?,?,?,?,?,?)",
      eventId, intentId, this.scopeId, type, now, actor, fingerprint, json);
  }
  #intent(sql, intentId) {
    return rows(sql.exec("SELECT * FROM okx_live_execution_intents WHERE intent_id=? AND scope_id=?", intentId, this.scopeId))[0] || null;
  }
  #frozen(sql) {
    const operatorStop=rows(sql.exec("SELECT reason FROM okx_live_operator_kill_switch WHERE scope_id=?",this.scopeId))[0];
    if(operatorStop) return {frozen:1,reason:operatorStop.reason,operatorKillSwitch:true};
    return rows(sql.exec("SELECT frozen,reason FROM okx_live_execution_freeze WHERE scope_id=?", this.scopeId))[0];
  }
  #recoverAbandoned(sql, now, timeoutMs) {
    const cutoff = now - timeoutMs;
    const abandoned = rows(sql.exec(
      "SELECT intent_id,fingerprint FROM okx_live_execution_intents WHERE scope_id=? AND state=? AND submission_claimed_at<=?",
      this.scopeId,STATES.SUBMITTING,cutoff
    ));
    for (const item of abandoned) {
      sql.exec("UPDATE okx_live_execution_intents SET state=?,next_reconcile_at=? WHERE intent_id=? AND state=?",
        STATES.UNKNOWN,now,item.intent_id,STATES.SUBMITTING);
      sql.exec("INSERT INTO okx_live_execution_freeze(scope_id,frozen,reason,updated_at) VALUES(?,1,?,?) ON CONFLICT(scope_id) DO UPDATE SET frozen=1,reason=CASE WHEN okx_live_execution_freeze.frozen=1 AND okx_live_execution_freeze.reason IS NOT NULL THEN okx_live_execution_freeze.reason ELSE excluded.reason END,updated_at=excluded.updated_at",
        this.scopeId,"ABANDONED_SUBMISSION_RECOVERED_AS_UNKNOWN",now);
      sql.exec("INSERT OR IGNORE INTO okx_live_execution_freeze_owners(scope_id,intent_id,reason,created_at) VALUES(?,?,?,?)",
        this.scopeId,item.intent_id,"ABANDONED_SUBMISSION_RECOVERED_AS_UNKNOWN",now);
      this.#event(sql,{intentId:item.intent_id,type:"SUBMISSION_RECOVERED_AS_UNKNOWN",now,
        actor:"durable-restart-recovery",fingerprint:item.fingerprint,
        details:{reason:"submission_outcome_not_persisted_no_retry",scopeFrozen:true}});
    }
    return abandoned.length;
  }

  recoverAbandonedSubmissions({now=this.clock(),timeoutMs=15000}={}) {
    if(!integer(now)||!Number.isSafeInteger(timeoutMs)||timeoutMs<1000) fail("INVALID_SUBMISSION_RECOVERY_WINDOW");
    return this.#tx(sql=>this.#recoverAbandoned(sql,now,timeoutMs));
  }

  listReconciliationCandidates({now=this.clock(),limit=20,submissionTimeoutMs=15000}={}) {
    if(!integer(now)||!Number.isSafeInteger(limit)||limit<1||limit>50||
        !Number.isSafeInteger(submissionTimeoutMs)||submissionTimeoutMs<1000) fail("INVALID_RECONCILIATION_BATCH");
    return this.#tx(sql=>{
      this.#expireDue(sql,now);
      this.#recoverAbandoned(sql,now,submissionTimeoutMs);
      return rows(sql.exec(
        "SELECT intent_id,state,next_reconcile_at,reserved_notional_usdt FROM okx_live_execution_intents WHERE scope_id=? AND state IN (?,?,?,?,?,?,?,?) AND (next_reconcile_at IS NULL OR next_reconcile_at<=?) AND (state NOT IN (?,?,?) OR reserved_notional_usdt>0 OR COALESCE((SELECT json_extract(r.observation_json,'$.positionNotionalUsdt') FROM okx_live_execution_reconciliations r WHERE r.scope_id=okx_live_execution_intents.scope_id AND r.intent_id=okx_live_execution_intents.intent_id ORDER BY r.observed_at DESC,r.observation_id DESC LIMIT 1),0)>0 OR COALESCE((SELECT f.frozen FROM okx_live_execution_freeze f WHERE f.scope_id=okx_live_execution_intents.scope_id),0)=1) ORDER BY COALESCE(next_reconcile_at,0),created_at LIMIT ?",
        this.scopeId,"UNKNOWN","ACKNOWLEDGED","PARTIALLY_FILLED","PARTIALLY_FILLED_UNPROTECTED",
        "PROTECTION_FAILED","FILLED","CANCELED","REJECTED",now,"FILLED","CANCELED","REJECTED",limit
      )).map(row=>Object.freeze({
        intentId:row.intent_id,state:row.state,nextReconcileAt:row.next_reconcile_at,
        reservedNotionalUsdt:row.reserved_notional_usdt
      }));
    });
  }

  #expireDue(sql, now) {
    const due = rows(sql.exec(
      "SELECT intent_id,fingerprint FROM okx_live_execution_intents WHERE scope_id=? AND state IN (?,?) AND expires_at<=?",
      this.scopeId, STATES.AWAITING_APPROVAL, STATES.APPROVED, now
    ));
    for (const item of due) {
      sql.exec("UPDATE okx_live_execution_intents SET state=?,reserved_notional_usdt=0,next_reconcile_at=NULL WHERE intent_id=? AND state IN (?,?) AND expires_at<=?",
        STATES.EXPIRED, item.intent_id, STATES.AWAITING_APPROVAL, STATES.APPROVED, now);
      this.#event(sql, { intentId:item.intent_id, type:"EXPIRED", now, actor:"ledger-expiry", fingerprint:item.fingerprint });
    }
    return due.length;
  }

  async createIntent({ intentId, proposal, riskDecision, now = this.clock(), expiresAt } = {}) {
    if (!text(intentId) || intentId.length > 128 || !integer(now) || !integer(expiresAt) || expiresAt <= now) fail("INVALID_EXECUTION_INTENT");
    if (!riskDecision || riskDecision.approved !== true || !riskDecision.policy || !riskDecision.snapshot) fail("RISK_APPROVAL_REQUIRED");
    const exactLossUnits = exactMoneyUnits(riskDecision.metrics?.modeledLossUnits);
    if (exactLossUnits === null) fail("EXACT_MODELED_LOSS_UNITS_REQUIRED");
    const canonical = canonicalize({...proposal,
      modeledLossUsdt:riskDecision.metrics?.modeledLossUsdt??riskDecision.policy?.maxLossPerTradeUsdt,
      modeledLossUnits:String(exactLossUnits)
    });
    if (canonical.mode !== "live" || canonical.product !== "SWAP" || canonical.marginMode !== "isolated" ||
        canonical.orderType !== "limit" || canonical.accountScopeId !== this.scopeId ||
        !text(canonical.instrumentId) || !text(canonical.clientOrderId) ||
        !text(canonical.algoClientOrderId) || !positive(canonical.notionalUsdt) || !positiveDecimalString(canonical.contractValue) ||
        !["long","short"].includes(canonical.direction) || !["net_mode","long_short_mode"].includes(canonical.positionMode) ||
        canonical.posSide !== (canonical.positionMode === "net_mode" ? "net" : canonical.direction) ||
        !text(canonical.orderBodyJson)) fail("INVALID_LIVE_PROPOSAL");
    let orderBody;
    try { orderBody = JSON.parse(canonical.orderBodyJson); } catch { fail("INVALID_APPROVED_ORDER_BODY"); }
    if (!orderBody || typeof orderBody !== "object" || Array.isArray(orderBody) ||
        JSON.stringify(orderBody) !== canonical.orderBodyJson ||
        orderBody.instId !== canonical.instrumentId || orderBody.tdMode !== "isolated" ||
        orderBody.ordType !== "limit" || orderBody.clOrdId !== canonical.clientOrderId ||
        orderBody.px !== canonical.px || orderBody.sz !== canonical.sz ||
        orderBody.side !== (canonical.direction === "long" ? "buy" : "sell") ||
        (canonical.positionMode === "long_short_mode" ? orderBody.posSide !== canonical.direction : orderBody.posSide !== undefined) ||
        !Array.isArray(orderBody.attachAlgoOrds) || orderBody.attachAlgoOrds.length !== 1) fail("INVALID_APPROVED_ORDER_BODY");
    const approvedAlgo = orderBody.attachAlgoOrds[0];
    if (!approvedAlgo || approvedAlgo.attachAlgoClOrdId !== canonical.algoClientOrderId ||
        approvedAlgo.tpTriggerPx !== canonical.tpTriggerPx || approvedAlgo.slTriggerPx !== canonical.slTriggerPx ||
        approvedAlgo.tpTriggerPxType !== "mark" || approvedAlgo.slTriggerPxType !== "mark" ||
        approvedAlgo.tpOrdPx !== "-1" || approvedAlgo.slOrdPx !== "-1") fail("INVALID_APPROVED_ORDER_PROTECTION");
    const proposalJson = JSON.stringify(canonical);
    const policy = canonicalize(riskDecision.policy), snapshot = canonicalize(riskDecision.snapshot);
    const riskMetrics = canonicalize(riskDecision.metrics ?? null);
    const fingerprintPayload = JSON.stringify(canonicalize({ proposal: canonical, riskPolicy: policy, riskSnapshot: snapshot, riskMetrics }));
    const fingerprint = await sha256Hex(this.cryptoProvider, fingerprintPayload);
    const riskSnapshotJson = JSON.stringify(snapshot), riskPolicyJson = JSON.stringify(policy);
    if (!positive(policy.maxAggregateExposureUsdt) || !integer(policy.maxConcurrentPositions) ||
        !integer(snapshot.observedAt) || now - snapshot.observedAt > (policy.maxSnapshotAgeMs ?? 15000) ||
        snapshot.observedAt > now || !Array.isArray(snapshot.openPositions)) fail("RISK_SNAPSHOT_STALE_OR_INVALID");
    return this.#tx(sql => {
      const ledgerNow = this.clock();
      if (!integer(ledgerNow)) fail("INVALID_LEDGER_CLOCK");
      // Never allow a caller-supplied timestamp to backdate the durable commit.
      const committedAt = Math.max(now,ledgerNow);
      if (expiresAt <= committedAt) fail("EXECUTION_INTENT_EXPIRED");
      if (committedAt - snapshot.observedAt > (policy.maxSnapshotAgeMs ?? 15000) ||
          snapshot.observedAt > committedAt) fail("RISK_SNAPSHOT_STALE_OR_INVALID");
      this.#expireDue(sql, committedAt);
      if (this.#frozen(sql)?.frozen === 1) fail("ACCOUNT_SCOPE_FROZEN");
      if (this.#intent(sql, intentId)) fail("INTENT_ID_EXISTS");
      const open = snapshot.openPositions;
      let exposureUnits = 0;
      const instruments = new Set();
      const reservedInstruments = new Set();
      for (const p of open) {
        const positionUnits = moneyUnitsUp(p?.notionalUsdt);
        if (!p || !text(p.instrumentId) || positionUnits === null || positionUnits <= 0) fail("INVALID_RECONCILED_POSITION");
        if (instruments.has(p.instrumentId)) fail("DUPLICATE_RECONCILED_POSITION");
        instruments.add(p.instrumentId); exposureUnits += positionUnits;
      }
      const active = rows(sql.exec(
        "SELECT instrument_id,reserved_notional_usdt FROM okx_live_execution_intents WHERE scope_id=? AND state IN (" + RESERVED.map(()=>"?").join(",") + ") AND reserved_notional_usdt>0",
        this.scopeId, ...RESERVED
      ));
      for (const r of active) {
        if (reservedInstruments.has(r.instrument_id)) fail("DUPLICATE_RESERVED_INSTRUMENT");
        const reservedUnits = moneyUnits(r.reserved_notional_usdt);
        if (reservedUnits === null) fail("INVALID_STORED_RESERVATION");
        instruments.add(r.instrument_id); reservedInstruments.add(r.instrument_id); exposureUnits += reservedUnits;
      }
      if (instruments.has(canonical.instrumentId)) fail(reservedInstruments.has(canonical.instrumentId) ? "DUPLICATE_RESERVED_INSTRUMENT" : "DUPLICATE_OPEN_INSTRUMENT");
      if (instruments.size >= policy.maxConcurrentPositions) fail("CONCURRENT_POSITION_LIMIT");
      const proposalUnits = moneyUnitsUp(canonical.notionalUsdt), maxExposureUnits = moneyUnitsDown(policy.maxAggregateExposureUsdt);
      if (proposalUnits === null || proposalUnits <= 0 || maxExposureUnits === null || exposureUnits + proposalUnits > maxExposureUnits) fail("AGGREGATE_EXPOSURE_LIMIT");
      // Persist the conservatively rounded 1e-8 USDT value, not the higher-
      // precision input. All later reservation and reconciliation readers can
      // then recover the exact approved integer units without precision loss.
      const storedNotionalUsdt=proposalUnits/100000000;
      if(moneyUnits(storedNotionalUsdt)!==proposalUnits) fail("INVALID_STORED_RESERVATION");
      sql.exec("INSERT INTO okx_live_execution_intents (intent_id,scope_id,fingerprint,proposal_json,risk_snapshot_json,risk_policy_json,instrument_id,notional_usdt,reserved_notional_usdt,client_order_id,algo_client_order_id,state,created_at,expires_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        intentId,this.scopeId,fingerprint,proposalJson,riskSnapshotJson,riskPolicyJson,canonical.instrumentId,storedNotionalUsdt,storedNotionalUsdt,canonical.clientOrderId,canonical.algoClientOrderId,STATES.AWAITING_APPROVAL,committedAt,expiresAt);
      this.#event(sql,{intentId,type:"AWAITING_APPROVAL",now:committedAt,fingerprint,details:{notionalUsdt:storedNotionalUsdt,instrumentId:canonical.instrumentId}});
      return Object.freeze({intentId,fingerprint,state:STATES.AWAITING_APPROVAL,expiresAt});
    });
  }

  approveIntent({ intentId, fingerprint, confirmationPhrase, reviewer, authority, now = this.clock() } = {}) {
    if (authority !== this.#approvalAuthority) fail("APPROVAL_AUTHORITY_REQUIRED");
    if (!text(intentId) || !text(reviewer) || !integer(now) || !/^[a-f0-9]{64}$/.test(fingerprint || "")) fail("INVALID_APPROVAL_REQUEST");
    return this.#tx(sql => {
      this.#expireDue(sql, now);
      if (this.#frozen(sql)?.frozen === 1) fail("ACCOUNT_SCOPE_FROZEN");
      const row = this.#intent(sql,intentId);
      if (!row) fail("INTENT_NOT_FOUND");
      if (row.state === STATES.EXPIRED) return Object.freeze({approved:false,reason:"APPROVAL_EXPIRED",intentId});
      if (row.state !== STATES.AWAITING_APPROVAL) fail("INTENT_NOT_AWAITING_APPROVAL");
      if (row.fingerprint !== fingerprint || confirmationPhrase !== "APPROVE " + intentId) fail("APPROVAL_FINGERPRINT_OR_PHRASE_MISMATCH");
      sql.exec("UPDATE okx_live_execution_intents SET state=?,reviewer=?,approved_at=? WHERE intent_id=? AND state=? AND expires_at>?",
        STATES.APPROVED,reviewer,now,intentId,STATES.AWAITING_APPROVAL,now);
      this.#event(sql,{intentId,type:"APPROVED",now,actor:reviewer,fingerprint});
      return Object.freeze({approved:true,intentId,reviewer,approvedAt:now,fingerprint});
    });
  }

  rejectIntent({ intentId, fingerprint, confirmationPhrase, reviewer, authority, now = this.clock() } = {}) {
    if (authority !== this.#approvalAuthority) fail("APPROVAL_AUTHORITY_REQUIRED");
    if (!text(intentId) || !text(reviewer) || !integer(now) ||
        !/^[a-f0-9]{64}$/.test(fingerprint || "")) fail("INVALID_REJECTION_REQUEST");
    return this.#tx(sql => {
      this.#expireDue(sql, now);
      const row = this.#intent(sql,intentId);
      if (!row) fail("INTENT_NOT_FOUND");
      if (row.state === STATES.EXPIRED) return Object.freeze({rejected:false,reason:"APPROVAL_EXPIRED",intentId});
      if (row.state !== STATES.AWAITING_APPROVAL && row.state !== STATES.APPROVED) fail("INTENT_NOT_REJECTABLE");
      if (now >= row.expires_at) fail("APPROVAL_EXPIRED");
      if (row.fingerprint !== fingerprint || confirmationPhrase !== "REJECT " + intentId) fail("REJECTION_FINGERPRINT_OR_PHRASE_MISMATCH");
      sql.exec("UPDATE okx_live_execution_intents SET state=?,reserved_notional_usdt=0,next_reconcile_at=NULL,reviewer=?,rejected_at=? WHERE intent_id=? AND state IN (?,?) AND expires_at>?",
        STATES.REJECTED,reviewer,now,intentId,STATES.AWAITING_APPROVAL,STATES.APPROVED,now);
      this.#event(sql,{intentId,type:"REJECTED",now,actor:reviewer,fingerprint,details:{reason:"human_reviewer_rejected"}});
      return Object.freeze({rejected:true,intentId,reviewer,rejectedAt:now});
    });
  }

  claimSubmission({ intentId, fingerprint, reconciledState, policy, now = this.clock() } = {}) {
    if (!text(intentId) || !/^[a-f0-9]{64}$/.test(fingerprint || "") || !integer(now) ||
        !reconciledState || !policy || !integer(reconciledState.observedAt) ||
        !Array.isArray(reconciledState.openPositions) || !Array.isArray(reconciledState.openOrders) || !positive(reconciledState.equityUsdt) || !positive(policy.capitalUsdt) || !positive(policy.maxAggregateExposureUsdt) ||
        !positive(policy.dailyLossLimitUsdt) || !positive(policy.weeklyLossLimitUsdt) || !positive(policy.maxDrawdownUsdt) ||
        !positiveOrZeroMoney(reconciledState.dailyRealizedLossUsdt) || !positiveOrZeroMoney(reconciledState.weeklyRealizedLossUsdt) || !positiveOrZeroMoney(reconciledState.strategyDrawdownUsdt) ||
        !integer(policy.maxConcurrentPositions) || !Number.isSafeInteger(policy.maxSnapshotAgeMs) ||
        policy.maxSnapshotAgeMs < 1) fail("INVALID_SUBMISSION_CLAIM");
    return this.#tx(sql => {
      this.#expireDue(sql, now);
      if (this.#frozen(sql)?.frozen === 1) fail("ACCOUNT_SCOPE_FROZEN");
      const row = this.#intent(sql,intentId);
      if (!row) fail("INTENT_NOT_FOUND");
      if (row.state === STATES.EXPIRED) return Object.freeze({claimed:false,reason:"APPROVAL_EXPIRED",intentId});
      if (row.state !== STATES.APPROVED) fail("INTENT_NOT_APPROVED");
      if (row.fingerprint !== fingerprint) fail("SUBMISSION_FINGERPRINT_MISMATCH");
      if (now - reconciledState.observedAt > policy.maxSnapshotAgeMs || reconciledState.observedAt > now) fail("RISK_SNAPSHOT_STALE");
      const latestReconciledSnapshot = rows(sql.exec(
        "SELECT MAX(CAST(json_extract(observation_json,'$.accountSnapshotAt') AS INTEGER)) AS observed_at FROM okx_live_execution_reconciliations WHERE scope_id=?",
        this.scopeId
      ))[0]?.observed_at;
      if (Number.isSafeInteger(latestReconciledSnapshot) && reconciledState.observedAt <= latestReconciledSnapshot) {
        fail("RISK_SNAPSHOT_PRECEDES_LEDGER_RECONCILIATION");
      }
      const approvedPolicy = JSON.parse(row.risk_policy_json);
      if (JSON.stringify(canonicalize(policy)) !== JSON.stringify(approvedPolicy)) {
        fail("RISK_POLICY_CHANGED_AFTER_APPROVAL");
      }
      let rowProposal;
      try { rowProposal = JSON.parse(row.proposal_json || "{}"); } catch { fail("INVALID_STORED_RESERVATION"); }
      // Older approved intents persisted before exact-unit accounting retain their immutable proposal/fingerprint.
      // Derive the fallback budget from stored USDT and round upward; never understate risk.
      const modeledLossUnits=exactMoneyUnits(rowProposal.modeledLossUnits)??moneyUnitsUp(rowProposal.modeledLossUsdt),dailyLossUnits=moneyUnitsUp(reconciledState.dailyRealizedLossUsdt);
      const weeklyLossUnits=moneyUnitsUp(reconciledState.weeklyRealizedLossUsdt),drawdownUnits=moneyUnitsUp(reconciledState.strategyDrawdownUsdt);
      const dailyLimitUnits=moneyUnitsDown(policy.dailyLossLimitUsdt),weeklyLimitUnits=moneyUnitsDown(policy.weeklyLossLimitUsdt),drawdownLimitUnits=moneyUnitsDown(policy.maxDrawdownUsdt);
      if([modeledLossUnits,dailyLossUnits,weeklyLossUnits,drawdownUnits,dailyLimitUnits,weeklyLimitUnits,drawdownLimitUnits].some(value=>value===null)) fail("INVALID_ATOMIC_LOSS_BUDGET");
      if(dailyLossUnits+modeledLossUnits>=dailyLimitUnits) fail("DAILY_LOSS_BUDGET_EXCEEDED");
      if(weeklyLossUnits+modeledLossUnits>=weeklyLimitUnits) fail("WEEKLY_LOSS_BUDGET_EXCEEDED");
      if(drawdownUnits+modeledLossUnits>=drawdownLimitUnits) fail("DRAWDOWN_BUDGET_EXCEEDED");
      let exposureUnits = 0, usedMarginUnits = 0;
      const instruments = new Set();
      for (const p of reconciledState.openPositions) {
        const positionUnits = moneyUnitsUp(p?.notionalUsdt), marginUnits = moneyUnitsUp(p?.marginUsdt);
        if (!p || !text(p.instrumentId) || positionUnits === null || positionUnits <= 0 || marginUnits === null || marginUnits <= 0) fail("INVALID_RECONCILED_POSITION");
        if (instruments.has(p.instrumentId)) fail("DUPLICATE_RECONCILED_POSITION");
        instruments.add(p.instrumentId); exposureUnits += positionUnits; usedMarginUnits += marginUnits;
      }
      for (const order of reconciledState.openOrders) {
        if (!order || !text(order.instrumentId) || typeof order.reduceOnly !== "boolean") fail("INVALID_RECONCILED_OPEN_ORDER");
        if (order.reduceOnly) continue;
        const orderUnits = moneyUnitsUp(order.notionalUsdt), orderMarginUnits = moneyUnitsUp(order.marginUsdt);
        if (orderUnits === null || orderUnits <= 0 || orderMarginUnits === null || orderMarginUnits <= 0) fail("INVALID_RECONCILED_OPEN_ORDER");
        if (order.instrumentId === row.instrument_id) fail("DUPLICATE_OPEN_INSTRUMENT");
        instruments.add(order.instrumentId);
        exposureUnits += orderUnits; usedMarginUnits += orderMarginUnits;
      }
      const active = rows(sql.exec(
        "SELECT intent_id,instrument_id,reserved_notional_usdt,proposal_json FROM okx_live_execution_intents WHERE scope_id=? AND state IN (" + RESERVED.map(()=>"?").join(",") + ") AND reserved_notional_usdt>0",
        this.scopeId, ...RESERVED
      ));
      const reservedInstruments = new Set();
      for (const r of active) {
        if (r.intent_id === intentId) continue;
        if (reservedInstruments.has(r.instrument_id)) fail("DUPLICATE_RESERVED_INSTRUMENT");
        reservedInstruments.add(r.instrument_id);
        const reservedUnits = moneyUnitsUp(r.reserved_notional_usdt);
        let reservedProposal;
        try { reservedProposal = JSON.parse(r.proposal_json || "{}"); } catch { fail("INVALID_STORED_RESERVATION"); }
        const reservedLeverage = Number(reservedProposal?.leverage);
        const reservedMarginUnits = Number.isFinite(reservedLeverage) && reservedLeverage > 0 ? moneyUnitsUp(Number(r.reserved_notional_usdt) / reservedLeverage) : null;
        if (reservedUnits === null || reservedMarginUnits === null || reservedMarginUnits <= 0) fail("INVALID_STORED_RESERVATION");
        reservedInstruments.add(r.instrument_id);
        const reflected=reconciledState.openOrders.filter(order=>(text(reservedProposal.clientOrderId)&&order.clientOrderId===reservedProposal.clientOrderId)||(text(reservedProposal.exchangeOrderId)&&order.orderId===reservedProposal.exchangeOrderId));
        if(reflected.length>1) fail("AMBIGUOUS_REFLECTED_ORDER_RESERVATION");
        if(reflected.length===1){
          const order=reflected[0],orderUnits=moneyUnitsUp(order.notionalUsdt),orderMarginUnits=moneyUnitsUp(order.marginUsdt);
          if(order.instrumentId!==r.instrument_id||orderUnits===null||orderMarginUnits===null||Math.abs(orderUnits-reservedUnits)>1||Math.abs(orderMarginUnits-reservedMarginUnits)>1) fail("REFLECTED_ORDER_RESERVATION_MISMATCH");
          continue;
        }
        instruments.add(r.instrument_id); exposureUnits += reservedUnits; usedMarginUnits += reservedMarginUnits;
      }
      if (instruments.has(row.instrument_id)) fail("DUPLICATE_OPEN_INSTRUMENT");
      if (instruments.size >= policy.maxConcurrentPositions) fail("CONCURRENT_POSITION_LIMIT");
      const rowUnits = moneyUnitsUp(row.notional_usdt), maxExposureUnits = moneyUnitsDown(policy.maxAggregateExposureUsdt);
      const rowLeverage = Number(rowProposal?.leverage);
      const rowMarginUnits = Number.isFinite(rowLeverage) && rowLeverage > 0 ? moneyUnitsUp(Number(row.notional_usdt) / rowLeverage) : null;
      const equityUnits = moneyUnitsDown(reconciledState.equityUsdt), capitalUnits = moneyUnitsDown(policy.capitalUsdt);
      if (rowUnits === null || maxExposureUnits === null || exposureUnits + rowUnits > maxExposureUnits) fail("AGGREGATE_EXPOSURE_LIMIT");
      if (rowMarginUnits === null || rowMarginUnits <= 0 || equityUnits === null || capitalUnits === null || usedMarginUnits + rowMarginUnits > Math.min(equityUnits, capitalUnits)) fail("INSUFFICIENT_LIVE_MARGIN");
      sql.exec("UPDATE okx_live_execution_intents SET state=?,submission_claimed_at=?,next_reconcile_at=? WHERE intent_id=? AND state=? AND fingerprint=?",
        STATES.SUBMITTING,now,now+15000,intentId,STATES.APPROVED,fingerprint);
      this.#event(sql,{intentId,type:"SUBMITTING",now,actor:"execution-coordinator",fingerprint,
        details:{reconciledAt:reconciledState.observedAt}});
      return Object.freeze({claimed:true,intentId,fingerprint,state:STATES.SUBMITTING,clOrdId:row.client_order_id});
    });
  }

  recordSubmissionOutcome({ intentId, outcome, exchangeOrderId = null, now = this.clock() } = {}) {
    if (!text(intentId) || !["ACKNOWLEDGED","UNKNOWN"].includes(outcome) || !integer(now)) fail("INVALID_SUBMISSION_OUTCOME");
    return this.#tx(sql => {
      const row = this.#intent(sql,intentId);
      if (!row || row.state !== STATES.SUBMITTING) fail("INTENT_NOT_SUBMITTING");
      if (outcome === "ACKNOWLEDGED" && !text(exchangeOrderId)) fail("EXCHANGE_ORDER_ID_REQUIRED");
      sql.exec("UPDATE okx_live_execution_intents SET state=?,exchange_order_id=?,next_reconcile_at=? WHERE intent_id=? AND state=?",
        outcome,exchangeOrderId,now+1000,intentId,STATES.SUBMITTING);
      this.#event(sql,{intentId,type:outcome,now,fingerprint:row.fingerprint,
        details:{exchangeOrderId:exchangeOrderId || null}});
      if (outcome === "UNKNOWN") {
        sql.exec("INSERT INTO okx_live_execution_freeze(scope_id,frozen,reason,updated_at) VALUES(?,1,?,?) ON CONFLICT(scope_id) DO UPDATE SET frozen=1,reason=CASE WHEN okx_live_execution_freeze.frozen=1 AND okx_live_execution_freeze.reason IS NOT NULL THEN okx_live_execution_freeze.reason ELSE excluded.reason END,updated_at=excluded.updated_at",
          this.scopeId,"SUBMISSION_OUTCOME_UNKNOWN",now);
        sql.exec("INSERT OR IGNORE INTO okx_live_execution_freeze_owners(scope_id,intent_id,reason,created_at) VALUES(?,?,?,?)",
          this.scopeId,intentId,"SUBMISSION_OUTCOME_UNKNOWN",now);
      }
      return Object.freeze({intentId,state:outcome,scopeFrozen:this.#frozen(sql)?.frozen===1});
    });
  }

  claimCancellation({ intentId, fingerprint, parentOrder, algoOrder, authority, emergencyStopRequired = false, reviewer, now = this.clock(), maxSnapshotAgeMs = 5000 } = {}) {
    if (!text(intentId) || !/^[a-f0-9]{64}$/.test(fingerprint || "") || !integer(now) ||
        !Number.isSafeInteger(maxSnapshotAgeMs) || maxSnapshotAgeMs < 1 ||
        typeof emergencyStopRequired !== "boolean" || !parentOrder ||
        (emergencyStopRequired && (!text(reviewer) || reviewer.length > 256))) fail("INVALID_CANCELLATION_CLAIM");
    return this.#tx(sql => {
      const operatorStop = rows(sql.exec("SELECT reason FROM okx_live_operator_kill_switch WHERE scope_id=?", this.scopeId))[0];
      if (emergencyStopRequired && !operatorStop) fail("OPERATOR_KILL_SWITCH_REQUIRED");
      if (operatorStop && authority !== this.#cancellationAuthority) fail("CANCELLATION_AUTHORITY_REQUIRED");
      if (!operatorStop && this.#frozen(sql)?.frozen === 1) fail("ACCOUNT_SCOPE_FROZEN");
      const row = this.#intent(sql, intentId);
      if (!row) fail("INTENT_NOT_FOUND");
      if (!["ACKNOWLEDGED", "PARTIALLY_FILLED"].includes(row.state)) fail("INTENT_NOT_CANCELLABLE");
      if (row.fingerprint !== fingerprint || !text(row.exchange_order_id)) fail("CANCELLATION_INTENT_MISMATCH");
      const proposal = JSON.parse(row.proposal_json);
      const observedAt = parentOrder.observedAt;
      const updatedAt = typeof parentOrder.uTime === "string" && /^\d{13}$/.test(parentOrder.uTime) ? Number(parentOrder.uTime) : NaN;
      if (!integer(observedAt) || observedAt > now || now - observedAt > maxSnapshotAgeMs ||
          !Number.isSafeInteger(updatedAt) || updatedAt <= 0 || updatedAt > observedAt) {
        fail("CANCELLATION_ORDER_SNAPSHOT_STALE");
      }
      if (parentOrder.instId !== row.instrument_id || parentOrder.clOrdId !== row.client_order_id ||
          parentOrder.ordId !== row.exchange_order_id ||
          parentOrder.state !== "live" ||
          parentOrder.side !== (proposal.direction === "long" ? "buy" : "sell") ||
          parentOrder.tdMode !== "isolated" || parentOrder.ordType !== "limit" ||
          parentOrder.attachAlgoClOrdId !== proposal.algoClientOrderId ||
          !positiveDecimalString(parentOrder.sz) || !positiveDecimalString(parentOrder.px) ||
          !nonNegativeDecimalString(parentOrder.accFillSz) ||
          compareDecimalStrings(parentOrder.sz, proposal.sz) !== 0 ||
          compareDecimalStrings(parentOrder.px, proposal.px) !== 0 ||
          compareDecimalStrings(parentOrder.accFillSz, parentOrder.sz) > 0 ||
          compareDecimalStrings(parentOrder.accFillSz, "0") !== 0) {
        fail("CANCELLATION_PARENT_ORDER_MISMATCH");
      }
      // OKX creates attached TP/SL algo orders only after the parent order is fully filled.
      // This automated cancel path is restricted to a still-live, completely unfilled parent.
      if (algoOrder !== null && algoOrder !== undefined) fail("UNEXPECTED_ACTIVE_ATTACHED_ALGO_FOR_UNFILLED_PARENT");
      const existing = rows(sql.exec(
        "SELECT operation_id,status FROM okx_live_execution_cancel_operations WHERE scope_id=? AND intent_id=? AND operation_type='PARENT_CANCEL'",
        this.scopeId, intentId
      ))[0];
      if (existing) fail("CANCELLATION_ALREADY_CLAIMED");
      const operationId = this.cryptoProvider?.randomUUID?.();
      if (!text(operationId)) fail("SECURE_RANDOM_UNAVAILABLE");
      sql.exec(
        "INSERT INTO okx_live_execution_cancel_operations(operation_id,scope_id,intent_id,operation_type,status,fingerprint,exchange_order_id,claimed_at,updated_at,details_json) VALUES(?,?,?,'PARENT_CANCEL','CLAIMED',?,?,?,?,?)",
        operationId, this.scopeId, intentId, fingerprint, row.exchange_order_id, now, now,
        JSON.stringify({ parentState: parentOrder.state, filledSize: parentOrder.accFillSz, attachedAlgoActive: false })
      );
      this.#event(sql, { intentId, type:"CANCEL_CLAIMED", now, actor:reviewer || "execution-cancel-client",
        fingerprint, details:{ operationId, exchangeOrderId:row.exchange_order_id, parentState:parentOrder.state, emergencyStopRequired } });
      return Object.freeze({ claimed:true, operationId, intentId, exchangeOrderId:row.exchange_order_id, status:"CLAIMED" });
    });
  }

  recordCancellationOutcome({ intentId, operationId, outcome, exchangeCode = null, authority, now = this.clock() } = {}) {
    if (!text(intentId) || !text(operationId) || !["ACKNOWLEDGED", "UNKNOWN"].includes(outcome) ||
        !integer(now) || (exchangeCode !== null && !text(exchangeCode))) fail("INVALID_CANCELLATION_OUTCOME");
    return this.#tx(sql => {
      const operatorStop = rows(sql.exec("SELECT reason FROM okx_live_operator_kill_switch WHERE scope_id=?", this.scopeId))[0];
      if (operatorStop && authority !== this.#cancellationAuthority) fail("CANCELLATION_AUTHORITY_REQUIRED");
      const operation = rows(sql.exec(
        "SELECT * FROM okx_live_execution_cancel_operations WHERE scope_id=? AND intent_id=? AND operation_id=? AND operation_type='PARENT_CANCEL'",
        this.scopeId, intentId, operationId
      ))[0];
      if (!operation || operation.status !== "CLAIMED") fail("CANCELLATION_NOT_CLAIMED");
      const row = this.#intent(sql, intentId);
      if (!row || row.fingerprint !== operation.fingerprint || row.exchange_order_id !== operation.exchange_order_id) {
        fail("CANCELLATION_INTENT_MISMATCH");
      }
      sql.exec(
        "UPDATE okx_live_execution_cancel_operations SET status=?,updated_at=?,exchange_code=?,details_json=? WHERE operation_id=? AND status='CLAIMED'",
        outcome, now, exchangeCode, JSON.stringify({ exchangeCode }), operationId
      );
      this.#event(sql, { intentId, type:outcome === "ACKNOWLEDGED" ? "CANCEL_ACKNOWLEDGED" : "CANCEL_UNKNOWN",
        now, actor:"execution-cancel-client", fingerprint:row.fingerprint,
        details:{ operationId, exchangeCode } });
      if (outcome === "UNKNOWN") {
        sql.exec("INSERT INTO okx_live_execution_freeze(scope_id,frozen,reason,updated_at) VALUES(?,1,?,?) ON CONFLICT(scope_id) DO UPDATE SET frozen=1,reason=CASE WHEN okx_live_execution_freeze.frozen=1 AND okx_live_execution_freeze.reason IS NOT NULL THEN okx_live_execution_freeze.reason ELSE excluded.reason END,updated_at=excluded.updated_at",
          this.scopeId, "CANCELLATION_OUTCOME_UNKNOWN", now);
        sql.exec("INSERT OR IGNORE INTO okx_live_execution_freeze_owners(scope_id,intent_id,reason,created_at) VALUES(?,?,?,?)",
          this.scopeId, intentId, "CANCELLATION_OUTCOME_UNKNOWN", now);
      }
      return Object.freeze({ intentId, operationId, status:outcome, scopeFrozen:this.#frozen(sql)?.frozen===1 });
    });
  }

  recordCancellationVerification({ intentId, operationId, observation, authority, now = this.clock() } = {}) {
    if (!text(intentId) || !text(operationId) || !observation || observation.verified !== true ||
        !["CANCELED", "FILLED", "REJECTED"].includes(observation.state) ||
        observation.parentTerminal !== true || observation.positionReconciled !== true ||
        typeof observation.protectionVerified !== "boolean" ||
        !Number.isSafeInteger(observation.observedAt) || !Number.isSafeInteger(observation.exchangeOrderUpdatedAt) ||
        !Number.isSafeInteger(observation.accountSnapshotAt) || !integer(now) ||
        observation.observedAt > now || observation.exchangeOrderUpdatedAt > observation.observedAt ||
        observation.accountSnapshotAt > now || !nonNegativeDecimalString(observation.filledSize) ||
        !positiveOrZeroMoney(observation.positionNotionalUsdt)) {
      fail("INVALID_CANCELLATION_VERIFICATION");
    }
    if ((observation.state === "FILLED" || observation.positionNotionalUsdt > 0) &&
        observation.protectionVerified !== true) fail("CANCELLATION_POSITION_NOT_PROTECTED");
    return this.#tx(sql => {
      const operatorStop = rows(sql.exec("SELECT reason FROM okx_live_operator_kill_switch WHERE scope_id=?", this.scopeId))[0];
      if (operatorStop && authority !== this.#cancellationAuthority) fail("CANCELLATION_AUTHORITY_REQUIRED");
      const operation = rows(sql.exec(
        "SELECT * FROM okx_live_execution_cancel_operations WHERE scope_id=? AND intent_id=? AND operation_id=? AND operation_type='PARENT_CANCEL'",
        this.scopeId, intentId, operationId
      ))[0];
      if (!operation || !["ACKNOWLEDGED", "UNKNOWN"].includes(operation.status)) fail("CANCELLATION_OUTCOME_REQUIRED");
      const row = this.#intent(sql, intentId);
      if (!row || row.fingerprint !== operation.fingerprint || row.exchange_order_id !== operation.exchange_order_id ||
          observation.clOrdId !== row.client_order_id) fail("CANCELLATION_INTENT_MISMATCH");
      const latest = rows(sql.exec(
        "SELECT observation_json FROM okx_live_execution_reconciliations WHERE scope_id=? AND intent_id=? ORDER BY observed_at DESC,observation_id DESC LIMIT 1",
        this.scopeId, intentId
      ))[0];
      if (!latest) fail("CANCELLATION_RECONCILIATION_REQUIRED");
      const persisted = JSON.parse(latest.observation_json);
      if (persisted.state !== observation.state || persisted.clOrdId !== row.client_order_id ||
          persisted.observedAt !== observation.observedAt || persisted.parentTerminal !== true ||
          persisted.positionReconciled !== true ||
          persisted.protectionVerified !== observation.protectionVerified ||
          persisted.positionNotionalUsdt !== observation.positionNotionalUsdt) {
        fail("CANCELLATION_RECONCILIATION_MISMATCH");
      }
      sql.exec("UPDATE okx_live_execution_cancel_operations SET status='VERIFIED_TERMINAL',updated_at=?,details_json=? WHERE operation_id=? AND status IN ('ACKNOWLEDGED','UNKNOWN')",
        now, JSON.stringify({ terminalState:observation.state, observedAt:observation.observedAt,
          positionReconciled:observation.positionReconciled, protectionVerified:observation.protectionVerified }),
        operationId);
      this.#event(sql, { intentId, type:"CANCEL_TERMINAL_VERIFIED", now, actor:"read-only-reconciler",
        fingerprint:row.fingerprint, details:{ operationId, terminalState:observation.state,
          observedAt:observation.observedAt } });
      return Object.freeze({ intentId, operationId, status:"VERIFIED_TERMINAL", terminalState:observation.state });
    });
  }

  recordReconciliation({ intentId, observation, now = this.clock() } = {}) {
    const allowedStates = ["ACKNOWLEDGED","PARTIALLY_FILLED","FILLED","CANCELED","REJECTED","PARTIALLY_FILLED_UNPROTECTED","PROTECTION_FAILED"];
    const nonNegative = value => typeof value === "number" && Number.isFinite(value) && value >= 0;
    if (!text(intentId) || !observation || observation.verified !== true ||
        !allowedStates.includes(observation.state) ||
        !integer(observation.observedAt) || !integer(observation.exchangeOrderUpdatedAt) || !integer(observation.accountSnapshotAt) || !integer(now) || observation.observedAt > now || observation.exchangeOrderUpdatedAt > now || observation.accountSnapshotAt > now ||
        observation.positionReconciled === true && observation.accountSnapshotAt < observation.exchangeOrderUpdatedAt ||
        typeof observation.protectionVerified !== "boolean" ||
        typeof observation.positionReconciled !== "boolean" ||
        typeof observation.parentTerminal !== "boolean" ||
        !nonNegative(observation.cumulativeFilledNotionalUsdt) ||
        !nonNegative(observation.remainingOrderNotionalUsdt) ||
        !nonNegative(observation.positionNotionalUsdt) ||
        !nonNegative(observation.reconciledFilledNotionalUsdt) ||
        !nonNegativeDecimalString(observation.filledSize)) fail("INVALID_RECONCILIATION_OBSERVATION");
    return this.#tx(sql => {
      const row = this.#intent(sql,intentId);
      const reconcilable = ["UNKNOWN","ACKNOWLEDGED","PARTIALLY_FILLED","PARTIALLY_FILLED_UNPROTECTED","PROTECTION_FAILED","FILLED","CANCELED","REJECTED"];
      if (!row || !reconcilable.includes(row.state)) fail("INTENT_NOT_RECONCILABLE");
      const reconciliationPolicy = JSON.parse(row.risk_policy_json);
      const maxObservationAgeMs = reconciliationPolicy.maxSnapshotAgeMs ?? 15000;
      if (!Number.isSafeInteger(maxObservationAgeMs) || maxObservationAgeMs < 1 ||
          now - observation.accountSnapshotAt > maxObservationAgeMs) fail("RECONCILIATION_OBSERVATION_STALE");
      if (row.last_reconciled_at !== null && row.last_reconciled_at !== undefined &&
          observation.observedAt <= row.last_reconciled_at) fail("RECONCILIATION_TIME_REGRESSION");
      if (observation.clOrdId !== row.client_order_id) fail("RECONCILIATION_CLIENT_ID_MISMATCH");
      const transitions = {
        UNKNOWN: allowedStates,
        ACKNOWLEDGED: ["ACKNOWLEDGED","PARTIALLY_FILLED","FILLED","CANCELED","REJECTED","PROTECTION_FAILED"],
        PARTIALLY_FILLED: ["PARTIALLY_FILLED","FILLED","CANCELED","PARTIALLY_FILLED_UNPROTECTED","PROTECTION_FAILED"],
        PARTIALLY_FILLED_UNPROTECTED: ["PARTIALLY_FILLED_UNPROTECTED","PARTIALLY_FILLED","FILLED","CANCELED","PROTECTION_FAILED"],
        PROTECTION_FAILED: ["PROTECTION_FAILED","PARTIALLY_FILLED","FILLED","CANCELED","PARTIALLY_FILLED_UNPROTECTED"],
        FILLED: ["FILLED","PROTECTION_FAILED"], CANCELED: ["CANCELED","PROTECTION_FAILED"], REJECTED: ["REJECTED"]
      };
      if (!transitions[row.state]?.includes(observation.state)) fail("INVALID_RECONCILIATION_TRANSITION");
      const cumulativeUnits = moneyUnits(observation.cumulativeFilledNotionalUsdt);
      const remainingUnits = moneyUnits(observation.remainingOrderNotionalUsdt);
      const positionUnits = moneyUnits(observation.positionNotionalUsdt);
      const reconciledFilledUnits = moneyUnits(observation.reconciledFilledNotionalUsdt);
      if (row.filled_size && compareDecimalStrings(observation.filledSize,row.filled_size)<0) {
        fail("CUMULATIVE_FILL_SIZE_REGRESSION");
      }
      const previousObservation = rows(sql.exec(
        "SELECT observation_json FROM okx_live_execution_reconciliations WHERE scope_id=? AND intent_id=? ORDER BY observed_at DESC,observation_id DESC LIMIT 1",
        this.scopeId,intentId
      ))[0];
      if (previousObservation) {
        const previous = JSON.parse(previousObservation.observation_json);
        if (observation.cumulativeFilledNotionalUsdt < previous.cumulativeFilledNotionalUsdt ||
            observation.remainingOrderNotionalUsdt > previous.remainingOrderNotionalUsdt ||
            observation.reconciledFilledNotionalUsdt < previous.reconciledFilledNotionalUsdt) {
          fail("RECONCILIATION_EXPOSURE_REGRESSION");
        }
      }
      const approvedUnits = moneyUnits(row.notional_usdt),approvedProposal=JSON.parse(row.proposal_json||"{}");
      const unfilledApprovedSize=subtractDecimalStrings(approvedProposal.sz,observation.filledSize);
      const terminalParent=observation.parentTerminal===true&&["FILLED","CANCELED","REJECTED"].includes(observation.state);
      if(observation.state==="FILLED"&&unfilledApprovedSize!=="0") fail("FILLED_SIZE_MISMATCH");
      const expectedRemainingSize=terminalParent?"0":unfilledApprovedSize;
      const remainingSize=observation.remainingSize??expectedRemainingSize;
      if(!nonNegativeDecimalString(remainingSize)||compareDecimalStrings(remainingSize,expectedRemainingSize)!==0) fail("RECONCILIATION_SIZE_MISMATCH");
      if (cumulativeUnits === null || remainingUnits === null || positionUnits === null || reconciledFilledUnits === null || approvedUnits === null ||
          remainingUnits > approvedUnits ||
          reconciledFilledUnits > cumulativeUnits ||
          observation.positionReconciled === true && reconciledFilledUnits !== cumulativeUnits) fail("RECONCILIATION_NOTIONAL_MISMATCH");
      const cumulativeFilled = cumulativeUnits / 100000000;
      const remainingOrder = remainingUnits / 100000000;
      const positionNotional = positionUnits / 100000000;
      let next = observation.state;
      const hasExposure = cumulativeFilled > 0 || positionNotional > 0;
      if (["FILLED","CANCELED","REJECTED"].includes(next) && observation.parentTerminal !== true) {
        fail("TERMINAL_PARENT_NOT_VERIFIED");
      }
      if (!["FILLED","CANCELED","REJECTED"].includes(next) && observation.parentTerminal === true) {
        fail("NONTERMINAL_STATE_HAS_TERMINAL_PARENT");
      }
      if (["FILLED","CANCELED","REJECTED"].includes(next) && remainingUnits !== 0) {
        fail("TERMINAL_ORDER_HAS_REMAINING_NOTIONAL");
      }
      if (next === "FILLED" && cumulativeUnits === 0) fail("FILLED_ORDER_HAS_ZERO_FILL");
      if (next === "REJECTED" && hasExposure) fail("REJECTED_ORDER_HAS_FILLED_EXPOSURE");
      if (next === "PARTIALLY_FILLED" && observation.protectionVerified !== true) {
        next = "PARTIALLY_FILLED_UNPROTECTED";
      }
      const verifiedFlatTerminal = observation.parentTerminal === true && observation.positionReconciled === true && positionNotional === 0;
      if (hasExposure && observation.protectionVerified !== true && !verifiedFlatTerminal &&
          ["ACKNOWLEDGED","FILLED","CANCELED"].includes(next)) next = "PROTECTION_FAILED";
      const safeToUnfreeze = ["FILLED","CANCELED","REJECTED"].includes(next) &&
        observation.parentTerminal === true &&
        observation.positionReconciled === true && reconciledFilledUnits === cumulativeUnits &&
        (positionNotional === 0 || observation.protectionVerified === true);
      const unreflectedUnits = Math.max(0, cumulativeUnits - reconciledFilledUnits);
      const reservation = (remainingUnits + unreflectedUnits) / 100000000;
      sql.exec("UPDATE okx_live_execution_intents SET state=?,filled_size=?,reserved_notional_usdt=?,protection_status=?,last_reconciled_at=?,next_reconcile_at=? WHERE intent_id=?",
        next,observation.filledSize,reservation,
        observation.protectionVerified?"VERIFIED":"UNVERIFIED",observation.observedAt,
        (!["FILLED","CANCELED","REJECTED"].includes(next) || reservation>0 || positionNotional>0 || this.#frozen(sql)?.frozen===1) ? now+5000 : null,intentId);
      if (["PARTIALLY_FILLED_UNPROTECTED","PROTECTION_FAILED"].includes(next) ||
          !safeToUnfreeze && ["PARTIALLY_FILLED_UNPROTECTED","PROTECTION_FAILED"].includes(row.state)) {
        sql.exec("INSERT INTO okx_live_execution_freeze(scope_id,frozen,reason,updated_at) VALUES(?,1,?,?) ON CONFLICT(scope_id) DO UPDATE SET frozen=1,reason=CASE WHEN okx_live_execution_freeze.frozen=1 AND okx_live_execution_freeze.reason IS NOT NULL THEN okx_live_execution_freeze.reason ELSE excluded.reason END,updated_at=excluded.updated_at",
          this.scopeId,next,now);
        sql.exec("INSERT OR IGNORE INTO okx_live_execution_freeze_owners(scope_id,intent_id,reason,created_at) VALUES(?,?,?,?)",
          this.scopeId,intentId,next,now);
      }
      const observationId = this.cryptoProvider?.randomUUID?.();
      if (!text(observationId)) fail("SECURE_RANDOM_UNAVAILABLE");
      const observationJson = JSON.stringify({
        clOrdId:observation.clOrdId,state:next,observedAt:observation.observedAt,exchangeOrderUpdatedAt:observation.exchangeOrderUpdatedAt,accountSnapshotAt:observation.accountSnapshotAt,
        filledSize:observation.filledSize,cumulativeFilledNotionalUsdt:cumulativeFilled,
        reconciledFilledNotionalUsdt:reconciledFilledUnits / 100000000,
        remainingOrderNotionalUsdt:remainingOrder,positionNotionalUsdt:positionNotional,
        positionReconciled:observation.positionReconciled,protectionVerified:observation.protectionVerified,
        parentTerminal:observation.parentTerminal
      });
      sql.exec("INSERT INTO okx_live_execution_reconciliations (observation_id,intent_id,scope_id,observed_at,state,fingerprint,observation_json) VALUES (?,?,?,?,?,?,?)",
        observationId,intentId,this.scopeId,observation.observedAt,next,row.fingerprint,observationJson);
      this.#event(sql,{intentId,type:"RECONCILED_"+next,now,actor:"read-only-exchange-observation",fingerprint:row.fingerprint,
        details:{observedAt:observation.observedAt,filledSize:observation.filledSize,
          cumulativeFilledNotionalUsdt:cumulativeFilled,remainingOrderNotionalUsdt:remainingOrder,
          positionNotionalUsdt:positionNotional,reconciledFilledNotionalUsdt:reconciledFilledUnits / 100000000,positionReconciled:observation.positionReconciled,
          protectionVerified:observation.protectionVerified}});
      if (safeToUnfreeze) {
        sql.exec("DELETE FROM okx_live_execution_freeze_owners WHERE scope_id=? AND intent_id=?",this.scopeId,intentId);
        const remaining = rows(sql.exec(
          "SELECT intent_id,state FROM okx_live_execution_intents WHERE scope_id=? AND intent_id<>? AND (state IN (?,?,?,?,?,?,?,?) OR reserved_notional_usdt>0 OR COALESCE((SELECT json_extract(r.observation_json,'$.positionNotionalUsdt') FROM okx_live_execution_reconciliations r WHERE r.scope_id=okx_live_execution_intents.scope_id AND r.intent_id=okx_live_execution_intents.intent_id ORDER BY r.observed_at DESC,r.observation_id DESC LIMIT 1),0)>0)",
          this.scopeId,intentId,STATES.AWAITING_APPROVAL,STATES.APPROVED,STATES.SUBMITTING,STATES.UNKNOWN,
          STATES.ACKNOWLEDGED,STATES.PARTIALLY_FILLED,STATES.PARTIALLY_FILLED_UNPROTECTED,STATES.PROTECTION_FAILED
        ));
        const freezeOwners = rows(sql.exec("SELECT intent_id FROM okx_live_execution_freeze_owners WHERE scope_id=?",this.scopeId));
        if (remaining.length === 0 && freezeOwners.length === 0) {
           sql.exec("INSERT INTO okx_live_execution_freeze(scope_id,frozen,reason,updated_at) VALUES(?,0,NULL,?) ON CONFLICT(scope_id) DO UPDATE SET frozen=0,reason=NULL,updated_at=excluded.updated_at",
             this.scopeId,now);
           sql.exec("UPDATE okx_live_execution_intents SET next_reconcile_at=NULL WHERE scope_id=? AND state IN (?,?) AND reserved_notional_usdt=0 AND COALESCE((SELECT json_extract(r.observation_json,'$.positionNotionalUsdt') FROM okx_live_execution_reconciliations r WHERE r.scope_id=okx_live_execution_intents.scope_id AND r.intent_id=okx_live_execution_intents.intent_id ORDER BY r.observed_at DESC,r.observation_id DESC LIMIT 1),0)=0",
             this.scopeId,STATES.FILLED,STATES.CANCELED);
         }
      }
      return Object.freeze({intentId,state:next,scopeFrozen:this.#frozen(sql)?.frozen===1,reservedNotionalUsdt:reservation});
    });
  }

  deferReconciliation({intentId,reason="ORDER_LOOKUP_NOT_FOUND",now=this.clock(),retryAfterMs=15000}={}) {
    if(!text(intentId)||typeof reason!=="string"||!/^[A-Z0-9_]{1,64}$/.test(reason)||
        !integer(now)||!Number.isSafeInteger(retryAfterMs)||retryAfterMs<1000||retryAfterMs>60000) {
      fail("INVALID_RECONCILIATION_DEFER");
    }
    return this.#tx(sql=>{
      const row=this.#intent(sql,intentId);
      if(!row||!["UNKNOWN","ACKNOWLEDGED","PARTIALLY_FILLED","PARTIALLY_FILLED_UNPROTECTED",
        "PROTECTION_FAILED","FILLED","CANCELED","REJECTED"].includes(row.state)) fail("INTENT_NOT_RECONCILABLE");
      const next=now+retryAfterMs;
      sql.exec("UPDATE okx_live_execution_intents SET next_reconcile_at=? WHERE intent_id=?",next,intentId);
      this.#event(sql,{intentId,type:"RECONCILIATION_DEFERRED",now,actor:"read-only-reconciler",
        fingerprint:row.fingerprint,details:{reason,retryAfterMs}});
      return Object.freeze({intentId,nextReconcileAt:next});
    });
  }

  getNextReconciliationAt() {
    const now=this.clock();
    if(!integer(now)) fail("INVALID_LEDGER_CLOCK");
    const row=rows(this.ctx.storage.sql.exec(
      "SELECT MIN(CASE WHEN next_reconcile_at IS NULL THEN ? ELSE next_reconcile_at END) AS next_at FROM okx_live_execution_intents WHERE scope_id=? AND state IN (?,?,?,?,?,?,?,?,?) AND (state NOT IN (?,?,?) OR reserved_notional_usdt>0 OR COALESCE((SELECT json_extract(r.observation_json,'$.positionNotionalUsdt') FROM okx_live_execution_reconciliations r WHERE r.scope_id=okx_live_execution_intents.scope_id AND r.intent_id=okx_live_execution_intents.intent_id ORDER BY r.observed_at DESC,r.observation_id DESC LIMIT 1),0)>0 OR COALESCE((SELECT f.frozen FROM okx_live_execution_freeze f WHERE f.scope_id=okx_live_execution_intents.scope_id),0)=1 OR EXISTS(SELECT 1 FROM okx_live_execution_freeze_owners o WHERE o.scope_id=okx_live_execution_intents.scope_id AND o.intent_id=okx_live_execution_intents.intent_id)) AND (next_reconcile_at IS NOT NULL OR state<>?)",
      now,this.scopeId,"SUBMITTING","UNKNOWN","ACKNOWLEDGED","PARTIALLY_FILLED","PARTIALLY_FILLED_UNPROTECTED",
      "PROTECTION_FAILED","FILLED","CANCELED","REJECTED","FILLED","CANCELED","REJECTED","SUBMITTING"
    ))[0];
    return row?.next_at ?? null;
  }

  freezeScope({ intentId, reason, now = this.clock() } = {}) {
    if (!text(intentId) || typeof reason !== "string" || !/^[A-Z0-9_]{1,64}$/.test(reason) || !integer(now)) {
      fail("INVALID_SCOPE_FREEZE_REQUEST");
    }
    return this.#tx(sql => {
      const row = this.#intent(sql,intentId);
      if (!row) fail("INTENT_NOT_FOUND");
      sql.exec("INSERT INTO okx_live_execution_freeze(scope_id,frozen,reason,updated_at) VALUES(?,1,?,?) ON CONFLICT(scope_id) DO UPDATE SET frozen=1,reason=CASE WHEN okx_live_execution_freeze.frozen=1 AND okx_live_execution_freeze.reason IS NOT NULL THEN okx_live_execution_freeze.reason ELSE excluded.reason END,updated_at=excluded.updated_at",
        this.scopeId,reason,now);
      sql.exec("INSERT OR IGNORE INTO okx_live_execution_freeze_owners(scope_id,intent_id,reason,created_at) VALUES(?,?,?,?)",
        this.scopeId,intentId,reason,now);
      sql.exec("UPDATE okx_live_execution_intents SET next_reconcile_at=? WHERE intent_id=?",now+5000,intentId);
      this.#event(sql,{intentId,type:"SCOPE_FROZEN",now,actor:"execution-monitor",fingerprint:row.fingerprint,details:{reason}});
      return Object.freeze({frozen:true,reason});
    });
  }

  getIntent(intentId) {
    if (!text(intentId)) fail("INVALID_INTENT_ID");
    const row = this.#intent(this.ctx.storage.sql,intentId);
    if (!row) return null;
    return Object.freeze({...row,proposal:deepFreeze(JSON.parse(row.proposal_json)),proposal_json:undefined});
  }
  getEvents(intentId) {
    if (!text(intentId)) fail("INVALID_INTENT_ID");
    return rows(this.ctx.storage.sql.exec("SELECT event_id,intent_id,event_type,occurred_at,actor,fingerprint,details_json FROM okx_live_execution_events WHERE scope_id=? AND intent_id=? ORDER BY event_seq",
      this.scopeId,intentId)).map(r=>({...r,details:JSON.parse(r.details_json),details_json:undefined}));
  }
  getReconciliations(intentId) {
    if (!text(intentId)) fail("INVALID_INTENT_ID");
    return rows(this.ctx.storage.sql.exec("SELECT observation_id,intent_id,observed_at,state,fingerprint,observation_json FROM okx_live_execution_reconciliations WHERE scope_id=? AND intent_id=? ORDER BY observed_at,observation_id",
      this.scopeId,intentId)).map(r=>({...r,observation:JSON.parse(r.observation_json),observation_json:undefined}));
  }
  getFreeze() {
    const row=this.#frozen(this.ctx.storage.sql);
    return Object.freeze({frozen:row?.frozen===1,reason:row?.reason ?? null});
  }

  activateOperatorKillSwitch({reason="OPERATOR_EMERGENCY_STOP",actor,authority,now=this.clock()}={}) {
    if(authority!==this.#approvalAuthority) fail("OPERATOR_KILL_SWITCH_AUTHORITY_REQUIRED");
    if(!text(actor)||actor.length>128||typeof reason!=="string"||!/^[A-Z0-9_]{1,64}$/.test(reason)||!integer(now)) fail("INVALID_OPERATOR_KILL_SWITCH_REQUEST");
    return this.#tx(sql=>{
      sql.exec("INSERT OR IGNORE INTO okx_live_operator_kill_switch(scope_id,reason,actor,activated_at) VALUES(?,?,?,?)",this.scopeId,reason,actor,now);
      const row=rows(sql.exec("SELECT reason,actor,activated_at FROM okx_live_operator_kill_switch WHERE scope_id=?",this.scopeId))[0];
      return Object.freeze({active:Boolean(row),reason:row?.reason??null,actor:row?.actor??null,activatedAt:row?.activated_at??null});
    });
  }

  /**
   * Append-only, scope-isolated strategy PnL/equity ledger. Import cursors and
   * their rows commit atomically; Risk Engine refuses metrics until all four
   * OKX Live fills/funding streams have completed their initial bounded scan.
   */
  commitRealizedPnlImportPage({streamKey,events,cursorBillId,complete,committedAt,baselineHighWaterBillId}={}) {
    const match=typeof streamKey==="string"&&streamKey.match(/^okx_live_(fills|funding):(BTC|ETH)-USDT-SWAP$/);
    if(!match||!Array.isArray(events)||events.length>100||!integer(committedAt)||
      typeof complete!=="boolean"||
      (cursorBillId!==null&&cursorBillId!==undefined&&(typeof cursorBillId!=="string"||!/^\d{1,24}$/.test(cursorBillId)))||
      (events.length>0&&!cursorBillId)||(baselineHighWaterBillId!==undefined&&(typeof baselineHighWaterBillId!=="string"||!/^\d{1,24}$/.test(baselineHighWaterBillId)))) fail("INVALID_STRATEGY_IMPORT_PAGE");
    const kind=match[1],instrumentId=match[2]+"-USDT-SWAP";
    const normalized=events.map(event=>{
      if(!event||event.source!==(kind==="fills"?"okx_live_fills":"okx_live_funding")||
        event.details?.instrumentId!==instrumentId||!text(event.eventId)||!text(event.sourceRef)||
        !integer(event.occurredAt)||event.occurredAt>committedAt||typeof event.pnlUsdt!=="number"||!Number.isFinite(event.pnlUsdt)||
        !event.details||typeof event.details!=="object"||Array.isArray(event.details)) fail("STRATEGY_IMPORT_EVENT_INVALID");
      const details=JSON.stringify(event.details);
      if(new TextEncoder().encode(details).byteLength>8192) fail("STRATEGY_IMPORT_EVENT_TOO_LARGE");
      return {...event,details};
    });
    const seen=new Set();
    for(const event of normalized){const key=event.source+"\u0000"+event.sourceRef;if(seen.has(key))fail("STRATEGY_IMPORT_DUPLICATE_SOURCE_REF");seen.add(key);}
    return this.#tx(sql=>{
      const prior=rows(sql.exec("SELECT * FROM okx_live_strategy_import_streams WHERE scope_id=? AND stream_key=?",this.scopeId,streamKey))[0];
      if(prior?.complete===1) fail("STRATEGY_IMPORT_STREAM_ALREADY_COMPLETE");
      if(prior?.baseline_high_water_bill_id&&baselineHighWaterBillId!==undefined&&prior.baseline_high_water_bill_id!==baselineHighWaterBillId) fail("STRATEGY_IMPORT_BASELINE_HIGH_WATER_IMMUTABLE");

      if(prior?.cursor_bill_id&&cursorBillId&&BigInt(cursorBillId)>=BigInt(prior.cursor_bill_id)) fail("STRATEGY_IMPORT_CURSOR_NOT_ADVANCING");
      if(prior?.cursor_bill_id&&cursorBillId===null&&!complete) fail("STRATEGY_IMPORT_CURSOR_REQUIRED");
      let appended=0,duplicates=0;
      for(const event of normalized){
        const existing=rows(sql.exec("SELECT event_id,occurred_at,pnl_usdt,details_json FROM okx_live_strategy_risk_events WHERE scope_id=? AND event_type='realized_pnl' AND source=? AND source_ref=?",this.scopeId,event.source,event.sourceRef))[0];
        if(existing){
          if(existing.event_id!==event.eventId||existing.occurred_at!==event.occurredAt||
            existing.pnl_usdt!==event.pnlUsdt||existing.details_json!==event.details) fail("STRATEGY_IMPORT_EVENT_COLLISION");
          duplicates++;continue;
        }
        sql.exec("INSERT INTO okx_live_strategy_risk_events(event_id,scope_id,event_type,occurred_at,pnl_usdt,equity_usdt,source,source_ref,details_json) VALUES(?,?,'realized_pnl',?,?,NULL,?,?,?)",
          event.eventId,this.scopeId,event.occurredAt,event.pnlUsdt,event.source,event.sourceRef,event.details);
        appended++;
      }
      // A terminal empty page marks completion without erasing the last durable high-water cursor.
      const effectiveCursorBillId=cursorBillId??prior?.cursor_bill_id??null;
      const pagesCommitted=(prior?.pages_committed??0)+1;
      const rowsCommitted=(prior?.rows_committed??0)+appended;
      const effectiveBaselineHighWaterBillId=baselineHighWaterBillId??prior?.baseline_high_water_bill_id??
        (!prior&&complete&&events.length===0?"0":null);
      sql.exec("INSERT INTO okx_live_strategy_import_streams(scope_id,stream_key,cursor_bill_id,complete,updated_at,pages_committed,rows_committed,baseline_high_water_bill_id) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(scope_id,stream_key) DO UPDATE SET cursor_bill_id=excluded.cursor_bill_id,complete=excluded.complete,updated_at=excluded.updated_at,pages_committed=excluded.pages_committed,rows_committed=excluded.rows_committed,baseline_high_water_bill_id=COALESCE(okx_live_strategy_import_streams.baseline_high_water_bill_id,excluded.baseline_high_water_bill_id)",
        this.scopeId,streamKey,effectiveCursorBillId,complete?1:0,committedAt,pagesCommitted,rowsCommitted,effectiveBaselineHighWaterBillId);
      return Object.freeze({streamKey,appended,duplicates,complete,cursorBillId:effectiveCursorBillId,pagesCommitted,rowsCommitted});
    });
  }

  appendEquitySnapshot({eventId,occurredAt,equityUsdt,source="okx_live_account_position_risk",sourceRef,details={}}={}) {
    if(!text(eventId)||!integer(occurredAt)||typeof equityUsdt!=="number"||!Number.isFinite(equityUsdt)||equityUsdt<=0||
      source!=="okx_live_account_position_risk"||!text(sourceRef)||!details||typeof details!=="object"||Array.isArray(details)||
      details.currency!=="USDT"||details.accountingField!=="balData.USDT.eq"||details.totalEqIgnored!==true||
      !integer(details.accountSnapshotTimestamp)||!integer(details.observedAt)||details.observedAt!==occurredAt) fail("INVALID_STRATEGY_EQUITY_SNAPSHOT");
    const json=JSON.stringify(details);
    if(new TextEncoder().encode(json).byteLength>8192) fail("STRATEGY_EQUITY_DETAILS_TOO_LARGE");
    return this.#tx(sql=>{
      const prior=rows(sql.exec("SELECT event_id,occurred_at,equity_usdt,details_json FROM okx_live_strategy_risk_events WHERE scope_id=? AND event_type='equity_snapshot' AND source=? AND source_ref=?",this.scopeId,source,sourceRef))[0];
      if(prior){
        if(prior.event_id!==eventId||prior.occurred_at!==occurredAt||prior.equity_usdt!==equityUsdt||prior.details_json!==json) fail("STRATEGY_EQUITY_SNAPSHOT_COLLISION");
        return Object.freeze({appended:false,duplicate:true,eventId});
      }
      const latest=rows(sql.exec("SELECT CAST(json_extract(details_json,'$.accountSnapshotTimestamp') AS INTEGER) AS exchange_snapshot_at,equity_usdt FROM okx_live_strategy_risk_events WHERE scope_id=? AND event_type='equity_snapshot' ORDER BY exchange_snapshot_at DESC,occurred_at DESC,event_id DESC LIMIT 1",this.scopeId))[0];
      if(latest){
        if(!integer(latest.exchange_snapshot_at)) fail("STRATEGY_EQUITY_SNAPSHOT_TIMESTAMP_INVALID");
        if(details.accountSnapshotTimestamp<latest.exchange_snapshot_at) fail("STRATEGY_EQUITY_SNAPSHOT_OUT_OF_ORDER");
        if(details.accountSnapshotTimestamp===latest.exchange_snapshot_at&&equityUsdt!==latest.equity_usdt) fail("STRATEGY_EQUITY_SNAPSHOT_TIMESTAMP_COLLISION");
      }
      sql.exec("INSERT INTO okx_live_strategy_risk_events(event_id,scope_id,event_type,occurred_at,pnl_usdt,equity_usdt,source,source_ref,details_json) VALUES(?,?,'equity_snapshot',?,NULL,?,?,?,?)",
        eventId,this.scopeId,occurredAt,equityUsdt,source,sourceRef,json);
      return Object.freeze({appended:true,duplicate:false,eventId});
    });
  }

  recordInitialEquityBaseline({baselineId,occurredAt,equityUsdt,source="OKX_LIVE_PRIVATE_READ",sourceRef}={}) {
    if(!text(baselineId)||!integer(occurredAt)||typeof equityUsdt!=="number"||!Number.isFinite(equityUsdt)||equityUsdt<=0||
      source!=="OKX_LIVE_PRIVATE_READ"||!text(sourceRef)) fail("INVALID_STRATEGY_EQUITY_BASELINE");
    return this.#tx(sql=>{
      const prior=rows(sql.exec("SELECT baseline_id,occurred_at,equity_usdt,source_ref FROM okx_live_strategy_equity_baseline WHERE scope_id=?",this.scopeId))[0];
      if(prior){
        if(prior.baseline_id!==baselineId||prior.occurred_at!==occurredAt||prior.equity_usdt!==equityUsdt||prior.source_ref!==sourceRef) fail("STRATEGY_EQUITY_BASELINE_ALREADY_SET");
        return Object.freeze({appended:false,duplicate:true,baselineId});
      }
      sql.exec("INSERT INTO okx_live_strategy_equity_baseline(scope_id,baseline_id,occurred_at,equity_usdt,source,source_ref) VALUES(?,?,?,?,?,?)",
        this.scopeId,baselineId,occurredAt,equityUsdt,source,sourceRef);
      return Object.freeze({appended:true,duplicate:false,baselineId});
    });
  }

  getImportCheckpoint(streamKey) {
    if(typeof streamKey!=="string"||!/^okx_live_(fills|funding):(BTC|ETH)-USDT-SWAP$/.test(streamKey)) fail("INVALID_STRATEGY_IMPORT_STREAM_KEY");
    const row=rows(this.ctx.storage.sql.exec("SELECT cursor_bill_id,complete,pages_committed,rows_committed,baseline_high_water_bill_id FROM okx_live_strategy_import_streams WHERE scope_id=? AND stream_key=?",this.scopeId,streamKey))[0];
    return row?Object.freeze({streamKey,cursorBillId:row.cursor_bill_id,complete:row.complete===1,pagesCommitted:row.pages_committed,rowsCommitted:row.rows_committed,baselineHighWaterBillId:row.baseline_high_water_bill_id??null}):null;
  }

  backfillImportBaselineHighWater(streamKey,committedAt=this.clock()) {
    const match=typeof streamKey==="string"&&streamKey.match(/^okx_live_(fills|funding):(BTC|ETH)-USDT-SWAP$/);
    if(!match||!integer(committedAt)) fail("INVALID_IMPORT_BASELINE_BACKFILL");
    return this.#tx(sql=>{
      const checkpoint=rows(sql.exec("SELECT complete,cursor_bill_id,baseline_high_water_bill_id FROM okx_live_strategy_import_streams WHERE scope_id=? AND stream_key=?",this.scopeId,streamKey))[0];
      if(!checkpoint||checkpoint.complete!==1) fail("IMPORT_BASELINE_BACKFILL_REQUIRES_COMPLETED_STREAM");
      if(checkpoint.baseline_high_water_bill_id) return Object.freeze({streamKey,baselineHighWaterBillId:checkpoint.baseline_high_water_bill_id,backfilled:false});
      // The original scan completed down to cursorBillId. Replaying from that
      // oldest scanned bill is conservative and idempotent; never guess a newer head.
      const sourceCursor=checkpoint.cursor_bill_id??null;
      const baseline=sourceCursor??"0";
      if(!/^\d{1,24}$/.test(baseline)) fail("IMPORT_BASELINE_BACKFILL_SOURCE_INVALID");
      sql.exec("UPDATE okx_live_strategy_import_streams SET baseline_high_water_bill_id=? WHERE scope_id=? AND stream_key=? AND baseline_high_water_bill_id IS NULL",baseline,this.scopeId,streamKey);
      sql.exec("INSERT INTO okx_live_strategy_import_baseline_backfill_audit(scope_id,stream_key,previous_baseline_high_water_bill_id,recovered_baseline_high_water_bill_id,source_cursor_bill_id,committed_at) VALUES(?,?,NULL,?,?,?)",this.scopeId,streamKey,baseline,sourceCursor,committedAt);
      return Object.freeze({streamKey,baselineHighWaterBillId:baseline,backfilled:true});
    });
  }

  getImportBaselineBackfillAudit(streamKey) {
    if(typeof streamKey!=="string"||!/^okx_live_(fills|funding):(BTC|ETH)-USDT-SWAP$/.test(streamKey)) fail("INVALID_STRATEGY_IMPORT_STREAM_KEY");
    return rows(this.ctx.storage.sql.exec("SELECT stream_key,previous_baseline_high_water_bill_id,recovered_baseline_high_water_bill_id,source_cursor_bill_id,committed_at FROM okx_live_strategy_import_baseline_backfill_audit WHERE scope_id=? AND stream_key=? ORDER BY audit_id",this.scopeId,streamKey))
      .map(row=>Object.freeze({streamKey:row.stream_key,previousBaselineHighWaterBillId:row.previous_baseline_high_water_bill_id??null,recoveredBaselineHighWaterBillId:row.recovered_baseline_high_water_bill_id,sourceCursorBillId:row.source_cursor_bill_id??null,committedAt:row.committed_at}));
  }

  getLatestEquitySnapshotAt() {
    const row=rows(this.ctx.storage.sql.exec("SELECT occurred_at FROM okx_live_strategy_risk_events WHERE scope_id=? AND event_type='equity_snapshot' ORDER BY CAST(json_extract(details_json,'$.accountSnapshotTimestamp') AS INTEGER) DESC,occurred_at DESC,event_id DESC LIMIT 1",this.scopeId))[0];
    return row?.occurred_at??null;
  }

  getInitialEquityBaseline() {
    const row=rows(this.ctx.storage.sql.exec("SELECT baseline_id,occurred_at,equity_usdt,source,source_ref FROM okx_live_strategy_equity_baseline WHERE scope_id=?",this.scopeId))[0];
    return row?Object.freeze({baselineId:row.baseline_id,occurredAt:row.occurred_at,equityUsdt:row.equity_usdt,source:row.source,sourceRef:row.source_ref}):null;
  }

  getStrategyImportStreams() {
    return rows(this.ctx.storage.sql.exec("SELECT stream_key,cursor_bill_id,complete,updated_at,pages_committed,rows_committed FROM okx_live_strategy_import_streams WHERE scope_id=? ORDER BY stream_key",this.scopeId))
      .map(row=>Object.freeze({streamKey:row.stream_key,cursorBillId:row.cursor_bill_id,complete:row.complete===1,updatedAt:row.updated_at,pagesCommitted:row.pages_committed,rowsCommitted:row.rows_committed}));
  }


  getIncrementalRefreshState(streamKey) {
    if(typeof streamKey!=="string"||!/^okx_live_(fills|funding):(BTC|ETH)-USDT-SWAP$/.test(streamKey)) fail("INVALID_INCREMENTAL_STREAM_KEY");
    const row=rows(this.ctx.storage.sql.exec("SELECT * FROM okx_live_incremental_refresh_state WHERE scope_id=? AND stream_key=?",this.scopeId,streamKey))[0];
    return row?Object.freeze({streamKey:row.stream_key,lastSuccessfulHighWaterBillId:row.last_successful_high_water_bill_id,
      targetHighWaterBillId:row.target_high_water_bill_id,inProgressAfterBillId:row.in_progress_after_bill_id,
      cycleMaxBillId:row.cycle_max_bill_id,status:row.status,cycleStartedAt:row.cycle_started_at,
      updatedAt:row.updated_at,pagesCommitted:row.pages_committed,rowsCommitted:row.rows_committed,baselineHighWaterBillId:row.baseline_high_water_bill_id??null}):null;
  }

  beginIncrementalRefresh(streamKey,committedAt=this.clock()) {
    if(typeof streamKey!=="string"||!/^okx_live_(fills|funding):(BTC|ETH)-USDT-SWAP$/.test(streamKey)||!integer(committedAt)) fail("INVALID_INCREMENTAL_REFRESH_START");
    return this.#tx(sql=>{
      const prior=rows(sql.exec("SELECT * FROM okx_live_incremental_refresh_state WHERE scope_id=? AND stream_key=?",this.scopeId,streamKey))[0];
      if(prior?.status==="HISTORY_GAP") fail("INCREMENTAL_HISTORY_GAP_REQUIRES_OPERATOR_RECOVERY");
      if(prior?.status==="RUNNING") return this.getIncrementalRefreshState(streamKey);
      const checkpoint=this.getImportCheckpoint(streamKey);
      if(!checkpoint?.complete) fail("INCREMENTAL_BASELINE_INCOMPLETE");
      const baseline=prior?.last_successful_high_water_bill_id??checkpoint.baselineHighWaterBillId;
      if(typeof baseline!=="string"||!/^\d{1,24}$/.test(baseline)) fail("INCREMENTAL_BASELINE_HIGH_WATER_MISSING");
      sql.exec("INSERT INTO okx_live_incremental_refresh_state(scope_id,stream_key,last_successful_high_water_bill_id,target_high_water_bill_id,in_progress_after_bill_id,cycle_max_bill_id,status,cycle_started_at,updated_at,pages_committed,rows_committed) VALUES(?,?,?,?,NULL,NULL,'RUNNING',?,?,0,0) ON CONFLICT(scope_id,stream_key) DO UPDATE SET target_high_water_bill_id=excluded.target_high_water_bill_id,in_progress_after_bill_id=NULL,cycle_max_bill_id=NULL,status='RUNNING',cycle_started_at=excluded.cycle_started_at,updated_at=excluded.updated_at,pages_committed=0,rows_committed=0",
        this.scopeId,streamKey,prior?.last_successful_high_water_bill_id??baseline,baseline,committedAt,committedAt);
      return this.getIncrementalRefreshState(streamKey);
    });
  }

  commitIncrementalPnlRefreshPage({streamKey,records,events,cursorBillId,status,committedAt,historyExhausted=false,pageLimit=100}={}) {
    if(typeof streamKey!=="string"||!/^okx_live_(fills|funding):(BTC|ETH)-USDT-SWAP$/.test(streamKey)||
      !Array.isArray(records)||!Array.isArray(events)||!["RUNNING","COMPLETE","HISTORY_GAP"].includes(status)||!integer(committedAt)||
      !Number.isSafeInteger(pageLimit)||pageLimit<1||pageLimit>100||records.length>pageLimit||typeof historyExhausted!=="boolean"||
      (historyExhausted&&(records.length>=pageLimit)))
      fail("INVALID_INCREMENTAL_PNL_PAGE");
    const state=this.getIncrementalRefreshState(streamKey);
    if(!state||state.status!=="RUNNING"||!state.targetHighWaterBillId) fail("INCREMENTAL_REFRESH_NOT_RUNNING");
    const ids=records.map(row=>row?.billId);let priorId;const seen=new Set();
    for(const id of ids){
      if(typeof id!=="string"||!/^\d{1,24}$/.test(id)||seen.has(id)) fail("INCREMENTAL_PAGE_INVALID_BILL_ID");
      const value=BigInt(id);
      if(priorId!==undefined&&value>=priorId) fail("INCREMENTAL_PAGE_ORDER_INVALID");
      if(state.inProgressAfterBillId!==null&&state.inProgressAfterBillId!==undefined&&value>=BigInt(state.inProgressAfterBillId)) fail("INCREMENTAL_CURSOR_NOT_ADVANCING");
      seen.add(id);priorId=value;
    }
    const oldest=ids.at(-1)??state.inProgressAfterBillId??null;
    if(ids.length&&cursorBillId!==oldest) fail("INCREMENTAL_CURSOR_MUST_MATCH_OLDEST_ROW");
    if(!ids.length&&status==="RUNNING") fail("INCREMENTAL_EMPTY_PAGE_CANNOT_RUN");
    const match=streamKey.match(/^okx_live_(fills|funding):(BTC|ETH)-USDT-SWAP$/);
    const kind=match[1],instrument=match[2]+"-USDT-SWAP",source="okx_live_"+kind,pageIds=new Set(ids);
    for(const row of records){
      if(!row||row.instType!=="SWAP"||row.instId!==instrument) fail("INCREMENTAL_PNL_RECORD_STREAM_MISMATCH");
      if(kind==="funding"&&(row.type!=="8"||row.ccy!=="USDT")) fail("INCREMENTAL_FUNDING_RECORD_INVALID");
    }
    const expected=records.filter(row=>kind!=="funding"||["173","174"].includes(row.subType)).map(row=>row.billId);
    const actual=new Set();
    for(const event of events){
      const billId=typeof event?.sourceRef==="string"&&event.sourceRef.startsWith(instrument+":")?event.sourceRef.slice(instrument.length+1):"";
      if(event?.source!==source||event.details?.instrumentId!==instrument||!pageIds.has(billId)||
        event.eventId!==source+":"+instrument+":"+billId||(kind==="funding"&&!["173","174"].includes(event.details?.subtype))||actual.has(billId))
        fail("INCREMENTAL_PNL_EVENT_STREAM_MISMATCH");
      actual.add(billId);
    }
    if(actual.size!==expected.length||expected.some(id=>!actual.has(id))) fail("INCREMENTAL_PNL_EVENT_SET_INCOMPLETE");
    const reached=ids.includes(state.targetHighWaterBillId)||
      (state.targetHighWaterBillId==="0"&&historyExhausted&&records.length<pageLimit);
    if(historyExhausted&&state.targetHighWaterBillId!=="0") fail("INCREMENTAL_HISTORY_EXHAUSTED_WITH_NONEMPTY_BASELINE");
    if(status==="COMPLETE"&&!reached) fail("INCREMENTAL_TARGET_NOT_REACHED");
    if(status==="RUNNING"&&reached) fail("INCREMENTAL_TARGET_REACHED_STATUS_MISMATCH");
    return this.#tx(sql=>{
      const current=rows(sql.exec("SELECT * FROM okx_live_incremental_refresh_state WHERE scope_id=? AND stream_key=?",this.scopeId,streamKey))[0];
      if(!current||current.status!=="RUNNING"||current.target_high_water_bill_id!==state.targetHighWaterBillId||
        current.in_progress_after_bill_id!==state.inProgressAfterBillId) fail("INCREMENTAL_REFRESH_STATE_CHANGED");
      let appended=0,duplicates=0;
      for(const event of events){
        const details=JSON.stringify(event.details);
        if(!text(event.eventId)||!integer(event.occurredAt)||event.occurredAt>committedAt||
          typeof event.pnlUsdt!=="number"||!Number.isFinite(event.pnlUsdt)||new TextEncoder().encode(details).byteLength>8192)
          fail("INVALID_INCREMENTAL_PNL_EVENT");
        const existing=rows(sql.exec("SELECT event_id,occurred_at,pnl_usdt,details_json FROM okx_live_strategy_risk_events WHERE scope_id=? AND event_type='realized_pnl' AND source=? AND source_ref=?",this.scopeId,event.source,event.sourceRef))[0];
        if(existing){
          if(existing.event_id!==event.eventId||existing.occurred_at!==event.occurredAt||existing.pnl_usdt!==event.pnlUsdt||existing.details_json!==details) fail("STRATEGY_IMPORT_EVENT_COLLISION");
          duplicates++;continue;
        }
        sql.exec("INSERT INTO okx_live_strategy_risk_events(event_id,scope_id,event_type,occurred_at,pnl_usdt,equity_usdt,source,source_ref,details_json) VALUES(?,?,'realized_pnl',?,?,NULL,?,?,?)",
          event.eventId,this.scopeId,event.occurredAt,event.pnlUsdt,event.source,event.sourceRef,details);
        appended++;
      }
      const pages=current.pages_committed+1,rowsCommitted=current.rows_committed+records.length;
      const cycleMax=current.cycle_max_bill_id??ids[0]??state.targetHighWaterBillId;
      const lastSuccessful=status==="COMPLETE"?cycleMax:current.last_successful_high_water_bill_id;
      // Freshness is anchored to the cycle's head observation, not its final page commit.
      // A long/resumed scan must not make old coverage appear newly observed.
      const freshnessAt=status==="COMPLETE"?current.cycle_started_at:committedAt;
      sql.exec("UPDATE okx_live_incremental_refresh_state SET last_successful_high_water_bill_id=?,in_progress_after_bill_id=?,cycle_max_bill_id=?,status=?,updated_at=?,pages_committed=?,rows_committed=? WHERE scope_id=? AND stream_key=?",
        lastSuccessful,status==="COMPLETE"?null:oldest,cycleMax,status,freshnessAt,pages,rowsCommitted,this.scopeId,streamKey);
      sql.exec("INSERT INTO okx_live_incremental_refresh_audit(scope_id,stream_key,cursor_bill_id,target_high_water_bill_id,status,committed_at,page_rows,pages_committed,rows_committed) VALUES(?,?,?,?,?,?,?,?,?)",
        this.scopeId,streamKey,oldest,state.targetHighWaterBillId,status,committedAt,records.length,pages,rowsCommitted);
      if(status==="COMPLETE") sql.exec("UPDATE okx_live_strategy_import_streams SET updated_at=? WHERE scope_id=? AND stream_key=?",committedAt,this.scopeId,streamKey);
      return Object.freeze({streamKey,status,pagesCommitted:pages,rowsCommitted,appended,duplicates,cursorBillId:oldest});
    });
  }

  getRiskMetrics({now=this.clock(),maxSnapshotAgeMs=30000,maxPnlAgeMs=300000,dayStart,weekStart,initialEquityUsdt}={}) {
    if(!integer(now)||!Number.isSafeInteger(maxSnapshotAgeMs)||maxSnapshotAgeMs<0||!Number.isSafeInteger(maxPnlAgeMs)||maxPnlAgeMs<1||(dayStart!==undefined&&(!Number.isSafeInteger(dayStart)||dayStart<0))||(weekStart!==undefined&&(!Number.isSafeInteger(weekStart)||weekStart<0))||(initialEquityUsdt!==undefined&&!positive(initialEquityUsdt))) fail("INVALID_STRATEGY_RISK_WINDOW");
    const required=["okx_live_fills:BTC-USDT-SWAP","okx_live_fills:ETH-USDT-SWAP","okx_live_funding:BTC-USDT-SWAP","okx_live_funding:ETH-USDT-SWAP"];
    const streams=this.getStrategyImportStreams();
    if(!required.every(key=>streams.some(item=>item.streamKey===key&&item.complete&&item.updatedAt<=now))) fail("STRATEGY_PNL_IMPORT_INCOMPLETE");
    if(!required.every(key=>{const item=streams.find(stream=>stream.streamKey===key);return Number.isSafeInteger(item?.updatedAt)&&now-item.updatedAt<=maxPnlAgeMs;})) fail("STRATEGY_PNL_IMPORT_STALE");
    const refreshes=required.map(key=>this.getIncrementalRefreshState(key));
    if(!refreshes.every(item=>item?.status==="COMPLETE"&&Number.isSafeInteger(item.updatedAt)&&item.updatedAt<=now)) fail("STRATEGY_PNL_INCREMENTAL_INCOMPLETE");
    if(!refreshes.every(item=>now-item.updatedAt<=maxPnlAgeMs)) fail("STRATEGY_PNL_INCREMENTAL_STALE");
    const sql=this.ctx.storage.sql;
    const baseline=rows(sql.exec("SELECT occurred_at,equity_usdt FROM okx_live_strategy_equity_baseline WHERE scope_id=?",this.scopeId))[0];
    if(!baseline) fail("STRATEGY_EQUITY_BASELINE_REQUIRED");
    // Allow at most 0.000001 USDT of OKX fractional precision noise.
    if(initialEquityUsdt!==undefined&&(!Number.isFinite(baseline.equity_usdt)||Math.abs(initialEquityUsdt-baseline.equity_usdt)>1e-6)) fail("STRATEGY_RISK_POLICY_MISMATCH");
    if((dayStart===undefined)!==(weekStart===undefined)) fail("STRATEGY_RISK_POLICY_MISMATCH");
    const latest=rows(sql.exec("SELECT occurred_at,equity_usdt,CAST(json_extract(details_json,'$.accountSnapshotTimestamp') AS INTEGER) AS exchange_snapshot_at FROM okx_live_strategy_risk_events WHERE scope_id=? AND event_type='equity_snapshot' ORDER BY exchange_snapshot_at DESC,occurred_at DESC,event_id DESC LIMIT 1",this.scopeId))[0];
    if(!latest) fail("EQUITY_SNAPSHOT_REQUIRED");
    if(!integer(latest.exchange_snapshot_at)) fail("STRATEGY_EQUITY_SNAPSHOT_TIMESTAMP_INVALID");
    if(latest.exchange_snapshot_at<baseline.occurred_at) fail("EQUITY_SNAPSHOT_BEFORE_BASELINE");
    if(latest.occurred_at>now||now-latest.occurred_at>maxSnapshotAgeMs) fail("EQUITY_SNAPSHOT_STALE");
    // Fixed UTC+7 accounting calendar (Asia/Ho_Chi_Minh): midnight local and Monday week start.
    let effectiveDayStart=dayStart,effectiveWeekStart=weekStart;
    if(effectiveDayStart===undefined){const offset=7*60*60*1000,localNow=now+offset;effectiveDayStart=Math.floor(localNow/86400000)*86400000-offset;const weekday=new Date(localNow).getUTCDay(),daysSinceMonday=(weekday+6)%7;effectiveWeekStart=effectiveDayStart-daysSinceMonday*86400000;}
    if(effectiveDayStart>now||effectiveWeekStart>effectiveDayStart) fail("STRATEGY_RISK_POLICY_MISMATCH");
    // Re-check append-only historical fill metadata before exposing risk metrics.
    // A liquidation/ADL may already sit below a completed import cursor, so a
    // normalizer-only block cannot protect previously imported history.
    const earliestLossWindowStart=Math.min(baseline.occurred_at,effectiveDayStart,effectiveWeekStart);
    const historicalFills=rows(sql.exec("SELECT details_json FROM okx_live_strategy_risk_events WHERE scope_id=? AND event_type='realized_pnl' AND source='okx_live_fills' AND occurred_at>=? AND occurred_at<=? ORDER BY occurred_at,event_id",
      this.scopeId,earliestLossWindowStart,now));
    const liquidationSubtypes=new Set(["100","101","102","103","104","105","106","107","125","126","127","128"]);
    for(const event of historicalFills){
      let details;
      try{details=JSON.parse(event.details_json);}catch{fail("STRATEGY_PNL_DETAILS_INVALID");}
      if(!details||typeof details!=="object"||Array.isArray(details))fail("STRATEGY_PNL_DETAILS_INVALID");
      if(liquidationSubtypes.has(details.subtype)||(typeof details.tradeId==="string"&&/^-\d+$/.test(details.tradeId))){
        fail("STRATEGY_LIQUIDATION_RECONCILIATION_REQUIRED");
      }
    }
    const pnl=rows(sql.exec("SELECT COALESCE(SUM(CASE WHEN occurred_at>=? AND occurred_at<=? AND pnl_usdt<0 THEN -pnl_usdt ELSE 0 END),0) AS daily_loss,COALESCE(SUM(CASE WHEN occurred_at>=? AND occurred_at<=? AND pnl_usdt<0 THEN -pnl_usdt ELSE 0 END),0) AS weekly_loss FROM okx_live_strategy_risk_events WHERE scope_id=? AND event_type='realized_pnl'",
      effectiveDayStart,now,effectiveWeekStart,now,this.scopeId))[0];
    const snapshots=rows(sql.exec("SELECT occurred_at,equity_usdt,CAST(json_extract(details_json,'$.accountSnapshotTimestamp') AS INTEGER) AS exchange_snapshot_at FROM okx_live_strategy_risk_events WHERE scope_id=? AND event_type='equity_snapshot' AND CAST(json_extract(details_json,'$.accountSnapshotTimestamp') AS INTEGER)>=? AND CAST(json_extract(details_json,'$.accountSnapshotTimestamp') AS INTEGER)<=? ORDER BY exchange_snapshot_at,occurred_at,event_id",this.scopeId,baseline.occurred_at,now));
    if(!snapshots.length) fail("EQUITY_SNAPSHOT_REQUIRED");
    let peak=baseline.equity_usdt,maxDrawdown=0;
    for(const item of snapshots){peak=Math.max(peak,item.equity_usdt);maxDrawdown=Math.max(maxDrawdown,peak-item.equity_usdt);}
    const roundUsdt=value=>Math.round(value*1e8)/1e8;
    return Object.freeze({dailyRealizedLossUsdt:roundUsdt(pnl.daily_loss),weeklyRealizedLossUsdt:roundUsdt(pnl.weekly_loss),
      strategyDrawdownUsdt:roundUsdt(maxDrawdown),currentDrawdownUsdt:roundUsdt(Math.max(0,peak-latest.equity_usdt)),
      currentEquityUsdt:latest.equity_usdt,equitySnapshotAt:latest.occurred_at,
      initialEquityUsdt:baseline.equity_usdt,initialEquityAt:baseline.occurred_at,
      accountingTimeZone:"Asia/Ho_Chi_Minh",source:"OKX_LIVE_DURABLE_STRATEGY_LEDGER",readOnly:true});
  }


}

export { STATES as OKX_LIVE_EXECUTION_STATES };
