import { DurableObject } from "cloudflare:workers";
import worker from "./okx-demo-worker.js";
import { createOkxDemoSnapshotLedgerRpcClass } from "./okx-demo-worker-durable-object.js";
import { createOkxDemoExecutionLedgerRpcClass } from "./okx-demo-execution-durable-object.js";

// Bind this class to a NEW, dedicated Preview-only SQLite Durable Object namespace.
export const OkxDemoSnapshotLedger =
  createOkxDemoSnapshotLedgerRpcClass(DurableObject);

// A separate SQLite class and namespace must be bound only in isolated Preview.
export const OkxDemoExecutionLedger =
  createOkxDemoExecutionLedgerRpcClass(DurableObject);

export default worker;
