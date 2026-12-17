import test from "node:test";
import assert from "node:assert/strict";
import { computeBuyAndHoldBenchmark } from "./benchmarks.js";

test("buy-and-hold benchmark uses equal allocation and charges matching two-sided costs", () => {
  const result = computeBuyAndHoldBenchmark({
    candlesBySymbol: {
      BTCUSDT: [
        { openTime: 0, open: 100, close: 100, closeTime: 299999 },
        { openTime: 300000, open: 110, close: 120, closeTime: 599999 }
      ],
      ETHUSDT: [
        { openTime: 0, open: 50, close: 50, closeTime: 299999 },
        { openTime: 300000, open: 55, close: 60, closeTime: 599999 }
      ]
    },
    startTime: 0,
    endTime: 599999,
    startingBalance: 100
  });
  assert.equal(result.allocationPerSymbol, 50);
  assert.equal(Object.keys(result.perSymbol).length, 2);
  assert.ok(result.endingBalance > 100);
  assert.ok(result.netPnl > 0);
  assert.equal(result.feeRate, 0.0004);
  assert.equal(result.spreadRate, 0.0002);
  assert.equal(result.slippageRate, 0.0002);
  assert.ok(Math.abs(result.executionCostRate - 0.0003) < 1e-12);
});

test("buy-and-hold benchmark rejects incomplete symbol histories", () => {
  assert.throws(() => computeBuyAndHoldBenchmark({
    candlesBySymbol: { BTCUSDT: [{ openTime: 1, open: 100, close: 100 }] },
    startTime: 0,
    endTime: 2
  }), /Insufficient benchmark candles/);
});

test("buy-and-hold benchmark rejects invalid spread assumptions", () => {
  assert.throws(() => computeBuyAndHoldBenchmark({
    candlesBySymbol: { BTCUSDT: [{ openTime: 0, open: 100, close: 100 }, { openTime: 300000, open: 100, close: 100 }] },
    startTime: 0,
    endTime: 300000,
    spreadRate: -0.1
  }), /Invalid buy-and-hold benchmark inputs/);
});
