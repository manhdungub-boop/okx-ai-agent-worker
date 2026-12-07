import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ENTRY = resolve(ROOT, "src/okx-demo-worker-cloudflare.js");
const NODE_BUILTIN = /^(?:node:|assert$|buffer$|crypto$|events$|fs$|http$|https$|module$|os$|path$|process$|stream$|timers$|url$|util$|zlib$)/;

function importsOf(source) {
  const found = [];
  const patterns = [
    /\b(?:import|export)\s+(?:[^"'()]*?\s+from\s*)?["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) found.push(match[1]);
  }
  return found;
}

function collectWorkerGraph(entry, seen = new Set()) {
  const filename = resolve(entry);
  if (seen.has(filename)) return seen;
  seen.add(filename);
  const source = readFileSync(filename, "utf8");

  for (const specifier of importsOf(source)) {
    assert.equal(
      NODE_BUILTIN.test(specifier),
      false,
      `Cloudflare Worker import graph must not depend on Node builtin: ${specifier} (from ${filename})`
    );
    if (specifier.startsWith(".")) {
      const dependency = resolve(dirname(filename), specifier);
      collectWorkerGraph(dependency, seen);
    } else {
      assert.equal(
        specifier,
        "cloudflare:workers",
        `Unexpected external Worker dependency: ${specifier}`
      );
    }
  }
  return seen;
}

test("Cloudflare Worker import graph contains no Node.js builtin dependencies", () => {
  const graph = collectWorkerGraph(ENTRY);
  assert.ok(graph.has(ENTRY));
  assert.ok(graph.has(resolve(ROOT, "src/okx-demo-worker.js")));
  assert.ok(graph.has(resolve(ROOT, "src/okx-demo-snapshot-sync.js")));
});

test("Cloudflare entrypoint binds the RPC adapter, not the Node test harness", () => {
  const source = readFileSync(ENTRY, "utf8");
  assert.match(source, /from ["']cloudflare:workers["']/);
  assert.match(source, /createOkxDemoSnapshotLedgerRpcClass\(DurableObject\)/);
  assert.match(source, /export const OkxDemoSnapshotLedger/);
});
