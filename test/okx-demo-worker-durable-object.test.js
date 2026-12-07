import test from "node:test";
import assert from "node:assert/strict";
import { createOkxDemoSnapshotLedgerRpcClass } from "../src/okx-demo-worker-durable-object.js";

test("RPC adapter extends the Cloudflare base and delegates scheduler ledger methods", async () => {
  const calls = [];
  class FakeDurableObject {
    constructor(ctx, env) {
      this.ctx = ctx;
      this.env = env;
      calls.push(["super", ctx, env]);
    }
  }
  class FakeLedger {
    constructor(ctx, env) {
      calls.push(["ledger", ctx, env]);
    }
    getLatestSnapshotTimes() {
      calls.push(["latest"]);
      return { equitySnapshotAt: null, cashBalanceSnapshotAt: null };
    }
    getEvents(input) {
      calls.push(["events", input]);
      return [{ eventId: "e1", occurredAt: 10 }];
    }
    getCashBalanceSnapshots(input) {
      calls.push(["cashRows", input]);
      return [{ snapshotId: "c1", occurredAt: 10 }];
    }
    claimSnapshotRun(input) {
      calls.push(["claim", input]);
      return { claimed: true };
    }
    releaseSnapshotRun(input) {
      calls.push(["release", input]);
      return true;
    }
    appendEquitySnapshot(input) {
      calls.push(["equity", input]);
      return { appended: true };
    }
    appendCashBalanceSnapshot(input) {
      calls.push(["cash", input]);
      return { appended: true };
    }
  }

  const ctx = { storage: "fake-storage" };
  const env = { scope: "preview" };
  const RpcLedger = createOkxDemoSnapshotLedgerRpcClass(FakeDurableObject, FakeLedger);
  const instance = new RpcLedger(ctx, env);

  assert.deepEqual(calls.slice(0, 2), [["super", ctx, env], ["ledger", ctx, env]]);
  assert.deepEqual(await instance.getLatestSnapshotTimes(), {
    equitySnapshotAt: null,
    cashBalanceSnapshotAt: null
  });
  const eventFilter = { eventType: "equity_snapshot" };
  assert.deepEqual(await instance.getEvents(eventFilter), [{ eventId: "e1", occurredAt: 10 }]);
  assert.deepEqual(await instance.getCashBalanceSnapshots(), [{ snapshotId: "c1", occurredAt: 10 }]);
  assert.deepEqual(await instance.claimSnapshotRun({ token: "t" }), { claimed: true });
  assert.equal(await instance.releaseSnapshotRun({ token: "t" }), true);
  assert.deepEqual(await instance.appendEquitySnapshot({ eventId: "e" }), { appended: true });
  assert.deepEqual(await instance.appendCashBalanceSnapshot({ snapshotId: "c" }), { appended: true });
  assert.deepEqual(calls.slice(2).map(call => call[0]), [
    "latest", "events", "cashRows", "claim", "release", "equity", "cash"
  ]);
  assert.deepEqual(calls.find(call => call[0] === "events"), ["events", eventFilter]);
});

test("RPC adapter rejects invalid base classes", () => {
  assert.throws(
    () => createOkxDemoSnapshotLedgerRpcClass(null),
    /INVALID_DURABLE_OBJECT_RPC_CONFIGURATION/
  );
});
