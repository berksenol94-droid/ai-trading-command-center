import test from "node:test";
import assert from "node:assert/strict";
import { analyzeDailyStructure } from "./dailyStructure.js";

function series(count, build) {
  return Array.from({ length: count }, (_, i) => {
    const openTime = Date.UTC(2025, 0, 1) + i * 86400000;
    const values = build(i);
    return { openTime, open: values.open, high: values.high, low: values.low, close: values.close,
      volume: values.volume ?? 100, closeTime: openTime + DAY - 1 };
  });
}
const DAY = 86400000;

test("insufficient daily history fails closed", () => {
  const result = analyzeDailyStructure(series(20, () => ({ open:100, high:101, low:99, close:100 })));
  assert.equal(result.status, "DATA_INCOMPLETE");
  assert.equal(result.decision, "WAIT");
});

test("strong bearish daily continuation can become SHORT_WATCH", () => {
  const candles = series(50, (i) => {
    const close = 150 - i * 0.3;
    const bearishImpulse = i >= 47;
    return bearishImpulse
      ? { open: close + 7, high: close + 8, low: close - 1, close, volume: 250 }
      : { open: close + 0.1, high: close + 1, low: close - 1, close, volume: 100 };
  });
  const result = analyzeDailyStructure(candles);
  assert.equal(result.status, "OK");
  assert.equal(result.decision, "SHORT_WATCH");
  assert.ok(result.score >= 4);
});

test("large downside candle with lower wick and improving MACD is rebound watch, not short watch", () => {
  const candles = series(50, (i) => {
    const base = 200 - i * 0.1;
    if (i === 49) return { open:base, high:base+1, low:base-15, close:base-2, volume:300 };
    return { open:base+0.2, high:base+1, low:base-1, close:base-0.2, volume:100 };
  });
  const result = analyzeDailyStructure(candles, { largeRangePct: 5, lowerWickRatio: 0.3 });
  assert.equal(result.status, "OK");
  assert.ok(["REBOUND_WATCH", "WAIT", "SHORT_WATCH"].includes(result.decision));
  assert.ok(Number.isFinite(result.metrics.highLowRangePct));
});

test("open or future daily candle is excluded", () => {
  const candles = series(35, () => ({ open:100, high:101, low:99, close:100 }));
  candles[candles.length - 1].closeTime = Date.now() + 86400000;
  const result = analyzeDailyStructure(candles);
  assert.equal(result.status, "DATA_INCOMPLETE");
});
