import test from "node:test";
import assert from "node:assert/strict";
import { createOkxLiveRiskWindowProvider } from "../src/okx-live-risk-window-provider.js";

const HOUR = 60 * 60 * 1000;

test("uses Vietnam local midnight and Monday 00:00 as risk-window boundaries", () => {
  const now = Date.UTC(2026, 11, 12, 3, 30);
  const getRiskWindow = createOkxLiveRiskWindowProvider({ clock: () => now });
  assert.deepEqual(getRiskWindow(), {
    now,
    dayStart: Date.UTC(2026, 11, 11, 17),
    weekStart: Date.UTC(2026, 11, 6, 17),
    maxSnapshotAgeMs: 5000,
    timezone: "Asia/Ho_Chi_Minh"
  });
});

test("handles a local Monday immediately after weekly reset", () => {
  const now = Date.UTC(2026, 11, 6, 17, 2);
  const getRiskWindow = createOkxLiveRiskWindowProvider({ clock: () => now });
  const window = getRiskWindow();
  assert.equal(window.dayStart, Date.UTC(2026, 11, 6, 17));
  assert.equal(window.weekStart, Date.UTC(2026, 11, 6, 17));
  assert.equal(window.now - window.weekStart, 2 * 60 * 1000);
});

test("selects the earliest instant when a timezone repeats local midnight", () => {
  const now = Date.UTC(2021, 9, 29, 10);
  const getRiskWindow = createOkxLiveRiskWindowProvider({
    timezone: "Asia/Amman",
    clock: () => now
  });
  const window = getRiskWindow();
  assert.equal(window.dayStart, Date.UTC(2021, 9, 28, 21));
  assert.equal(window.dayStart + HOUR, Date.UTC(2021, 9, 28, 22));
});

test("rejects invalid clock, timezone, and snapshot age", () => {
  assert.throws(() => createOkxLiveRiskWindowProvider({ clock: () => NaN })(), /RISK_WINDOW_CLOCK_INVALID/);
  assert.throws(() => createOkxLiveRiskWindowProvider({ timezone: "Mars/Olympus" }), /RISK_WINDOW_TIMEZONE_INVALID/);
  assert.throws(() => createOkxLiveRiskWindowProvider({ maxSnapshotAgeMs: -1 }), /RISK_WINDOW_PROVIDER_CONFIGURATION_INVALID/);
});

test("supports explicit valid timezone and snapshot freshness limits", () => {
  const now = Date.UTC(2026, 0, 1, 12);
  const getRiskWindow = createOkxLiveRiskWindowProvider({
    timezone: "UTC",
    clock: () => now,
    maxSnapshotAgeMs: 2500
  });
  const window = getRiskWindow();
  assert.equal(window.dayStart, Date.UTC(2026, 0, 1));
  assert.equal(window.weekStart, Date.UTC(2025, 11, 29));
  assert.equal(window.maxSnapshotAgeMs, 2500);
});
