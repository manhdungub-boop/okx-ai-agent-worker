import test from "node:test";
import assert from "node:assert/strict";
import worker, { OkxDemoSnapshotLedger, runOkxDemoSnapshotCron } from "../src/okx-demo-worker.js";

const now = 1_800_000_000_000;

function makeLedger({ latest, claimed = true } = {}) {
  const calls = [];
  return {
    calls,
    async getLatestSnapshotTimes() {
      calls.push("latest");
      return latest ?? { equitySnapshotAt: null, cashBalanceSnapshotAt: null };
    },
    async claimSnapshotRun(input) {
      calls.push(["claim", input]);
      return { claimed, leaseUntil: input.now + input.leaseMs };
    },
    async releaseSnapshotRun(input) {
      calls.push(["release", input]);
      return true;
    }
  };
}

function makeEnv(ledger, overrides = {}) {
  return {
    OKX_DEMO_MODE: "demo",
    OKX_DEMO_API_KEY: "demo-key",
    OKX_DEMO_SECRET_KEY: "demo-secret",
    OKX_DEMO_PASSPHRASE: "demo-passphrase",
    OKX_DEMO_LEDGER: {
      idFromName(name) {
        assert.equal(name, "okx-demo-preview-single-account");
        return "demo-object-id";
      },
      get(id) {
        assert.equal(id, "demo-object-id");
        return ledger;
      }
    },
    ...overrides
  };
}

test("cron fails closed unless explicitly configured for Demo mode", async () => {
  const ledger = makeLedger();
  await assert.rejects(
    () => runOkxDemoSnapshotCron(makeEnv(ledger, { OKX_DEMO_MODE: "live" }), () => now),
    /DEMO_MODE_REQUIRED/
  );
  assert.deepEqual(ledger.calls, []);
});

test("cron fails closed when the dedicated ledger binding is absent", async () => {
  await assert.rejects(
    () => runOkxDemoSnapshotCron({ OKX_DEMO_MODE: "demo" }, () => now),
    /DEMO_LEDGER_BINDING_REQUIRED/
  );
});

test("cron rejects invalid scheduler clocks before reading or claiming the ledger", async () => {
  const ledger = makeLedger();
  await assert.rejects(
    () => runOkxDemoSnapshotCron(makeEnv(ledger), () => Number.NaN),
    /INVALID_SCHEDULER_CLOCK/
  );
  assert.deepEqual(ledger.calls, []);
});

test("cron stops for future or malformed snapshot timestamps", async () => {
  const ledger = makeLedger({
    latest: { equitySnapshotAt: now + 1, cashBalanceSnapshotAt: now - 10_000 }
  });
  const result = await runOkxDemoSnapshotCron(makeEnv(ledger), () => now);
  assert.equal(result.status, "ATTENTION_REQUIRED");
  assert.equal(result.reason, "SNAPSHOT_CLOCK_SKEW");
  assert.equal(result.orderExecution, false);
  assert.deepEqual(ledger.calls, ["latest"]);
});

test("cron skips a fresh pair of snapshots without claiming a lease", async () => {
  const ledger = makeLedger({
    latest: { equitySnapshotAt: now - 30_000, cashBalanceSnapshotAt: now - 20_000 }
  });
  const result = await runOkxDemoSnapshotCron(makeEnv(ledger), () => now);
  assert.equal(result.status, "NOT_DUE");
  assert.equal(result.mode, "demo");
  assert.equal(result.readOnly, true);
  assert.equal(result.orderExecution, false);
  assert.deepEqual(ledger.calls, ["latest"]);
});

test("cron skips duplicate invocations when another scheduler owns the lease", async () => {
  const ledger = makeLedger({ claimed: false });
  const result = await runOkxDemoSnapshotCron(makeEnv(ledger), () => now);
  assert.equal(result.status, "SKIPPED_ALREADY_RUNNING");
  assert.equal(result.orderExecution, false);
  assert.equal(ledger.calls.length, 2);
  assert.equal(ledger.calls[0], "latest");
  assert.equal(ledger.calls[1][0], "claim");
});

test("cron releases its lease when Demo credentials are missing", async () => {
  const ledger = makeLedger();
  const env = makeEnv(ledger, { OKX_DEMO_SECRET_KEY: "" });
  await assert.rejects(
    () => runOkxDemoSnapshotCron(env, () => now),
    /OKX_DEMO_CREDENTIALS_REQUIRED/
  );
  assert.equal(ledger.calls[0], "latest");
  assert.equal(ledger.calls[1][0], "claim");
  assert.equal(ledger.calls[2][0], "release");
  assert.equal(ledger.calls[2][1].token.length > 0, true);
});

test("cron does not claim a lease when snapshot storage read fails", async () => {
  const ledger = makeLedger();
  ledger.getLatestSnapshotTimes = async () => { throw new Error("STORAGE_UNAVAILABLE"); };
  await assert.rejects(
    () => runOkxDemoSnapshotCron(makeEnv(ledger), () => now),
    /STORAGE_UNAVAILABLE/
  );
  assert.deepEqual(ledger.calls, []);
});

test("Worker exposes no public HTTP API", async () => {
  const response = await worker.fetch(new Request("https://preview.invalid/"));
  assert.equal(response.status, 404);
  assert.equal(await response.text(), "Not Found");
});

test("Worker keeps execution HTTP closed without the explicit Preview flag",async()=>{
 const response=await worker.fetch(new Request("https://preview.invalid/api/demo/execution/health"),{OKX_DEMO_EXECUTION_ENABLED:"false"});
 assert.equal(response.status,404);
 assert.equal(await response.text(),"Not Found");
});

test("Worker returns a generic unavailable response when explicitly enabled but not fully configured",async()=>{
 const response=await worker.fetch(new Request("https://preview.invalid/api/demo/execution/health"),{OKX_DEMO_EXECUTION_ENABLED:"true"});
 assert.equal(response.status,503);
 assert.deepEqual(await response.json(),{error:"DEMO_EXECUTION_UNAVAILABLE"});
});

test("Worker module exports the Durable Object class for its dedicated binding", () => {
  assert.equal(typeof OkxDemoSnapshotLedger, "function");
});

test("scheduled handler registers a caught task and does not leak Cron errors", async () => {
  let registered;
  const ctx = { waitUntil(promise) { registered = promise; } };
  const previousError = console.error;
  const logs = [];
  console.error = (...args) => logs.push(args);
  try {
    await worker.scheduled({}, { OKX_DEMO_MODE: "demo" }, ctx);
    assert.ok(registered instanceof Promise);
    await registered;
    assert.deepEqual(logs, [["OKX_DEMO_CRON_FAILED"]]);
  } finally {
    console.error = previousError;
  }
});
