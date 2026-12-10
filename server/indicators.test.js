import test from "node:test";
import assert from "node:assert/strict";
import { ema, rsi, atr, calculateIndicators } from "./indicators.js";

test("EMA returns null when there are too few values", () => {
  assert.equal(ema([1, 2, 3], 5), null);
});
test("EMA calculates a finite moving average", () => {
  const result = ema([1, 2, 3, 4, 5], 3);
  assert.equal(Number.isFinite(result), true);
  assert.ok(result > 3);
});
test("RSI returns 100 for a monotonic rise", () => {
  assert.equal(rsi(Array.from({ length: 20 }, (_, i) => i + 1), 14), 100);
});
test("ATR is positive for valid candles", () => {
  const candles = Array.from({ length: 20 }, (_, i) => ({ high: 101 + i, low: 99 + i, close: 100 + i }));
  assert.ok(atr(candles, 14) > 0);
});
test("indicator output contains finite values or nulls only", () => {
  const candles = Array.from({ length: 100 }, (_, i) => ({ open: 100 + i, high: 102 + i, low: 99 + i, close: 101 + i, volume: 10 }));
  for (const value of Object.values(calculateIndicators(candles))) assert.ok(value === null || Number.isFinite(value));
});