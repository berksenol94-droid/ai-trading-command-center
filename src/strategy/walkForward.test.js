import test from "node:test";
import assert from "node:assert/strict";
import { buildWalkForwardWindows, summarizeWalkForwardFolds } from "./walkForward.js";
const DAY = 24 * 60 * 60 * 1000;
test("creates chronological non-overlapping 30-day test windows after warm-up", () => {
  const windows = buildWalkForwardWindows({ startTime: 0, endTime: 105 * DAY, warmupDays: 15, testDays: 30 });
  assert.equal(windows.length, 3);
  assert.deepEqual(windows[0], { warmupStart: 0, testStart: 15 * DAY, testEnd: 45 * DAY - 1 });
  assert.equal(windows[1].testStart, 45 * DAY);
  assert.equal(windows[2].testStart, 75 * DAY);
  assert.ok(windows[1].testStart > windows[0].testEnd);
  assert.ok(windows[2].testStart > windows[1].testEnd);
});
test("rejects invalid or insufficient walk-forward periods", () => {
  assert.throws(() => buildWalkForwardWindows({ startTime: 10, endTime: 10 }), /geçersiz/);
  assert.throws(() => buildWalkForwardWindows({ startTime: 0, endTime: 20 * DAY }), /yeterli/);
});
test("reports consistency and exposes weak out-of-sample folds", () => {
  const report = summarizeWalkForwardFolds([
    { start: 1, end: 2, metrics: { returnPct: 8, maxDrawdownPct: 3, totalTrades: 20, winRatePct: 60, profitFactor: 1.5 } },
    { start: 3, end: 4, metrics: { returnPct: -5, maxDrawdownPct: 9, totalTrades: 18, winRatePct: 40, profitFactor: 0.7 } },
    { start: 5, end: 6, metrics: { returnPct: 2, maxDrawdownPct: 4, totalTrades: 22, winRatePct: 55, profitFactor: 1.2 } }
  ]);
  assert.equal(report.positiveFolds, 2);
  assert.equal(report.positiveFoldRatePct, 66.67);
  assert.equal(report.worstFoldReturnPct, -5);
  assert.equal(report.totalTrades, 60);
  assert.equal(report.folds[1].profitFactor, 0.7);
});
test("rejects incomplete fold metrics instead of silently treating them as success", () => {
  assert.throws(() => summarizeWalkForwardFolds([{ metrics: { returnPct: 5 } }]), /eksik veya geçersiz/);
});

test("includes a final out-of-sample candle when endTime is its inclusive close timestamp", () => {
  const windows = buildWalkForwardWindows({
    startTime: 0,
    endTime: 45 * DAY - 1,
    warmupDays: 15,
    testDays: 30
  });
  assert.equal(windows.length, 1);
  assert.equal(windows[0].testEnd, 45 * DAY - 1);
});
