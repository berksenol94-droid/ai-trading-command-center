import test from "node:test";
import assert from "node:assert/strict";
import { runStoredSpotWalkForward, FIVE_MINUTES } from "./storedSpotWalkForward.js";

const DAY = 24 * 60 * 60 * 1000;
const start = 1_800_000_000_000;
const end = start + 105 * DAY - 1;

test("requires candle-aligned date ranges and rejects non-Spot execution settings", async () => {
  await assert.rejects(() => runStoredSpotWalkForward({
    startTime: start + 1, endTime: end
  }), /align to complete 5m candles/);
  await assert.rejects(() => runStoredSpotWalkForward({
    startTime: start, endTime: end, settings: { maxLeverage: 2 }
  }), /LONG-only, 1x/);
  await assert.rejects(() => runStoredSpotWalkForward({
    startTime: start, endTime: end, settings: { allowShort: true }
  }), /LONG-only, 1x/);
});

test("fails closed when a historical fold has less than 99.5% candle coverage", async () => {
  await assert.rejects(() => runStoredSpotWalkForward({
    symbols: ["BTCUSDT"],
    startTime: start,
    endTime: end,
    fetchImpl: async () => ({ ok: true, json: async () => ({
      symbol: "BTCUSDT", timeframe: "5m", source: "BINANCE_SPOT",
      candles: [{
        symbol: "BTCUSDT", timeframe: "5m",
        openTime: start, closeTime: start + FIVE_MINUTES - 1,
        open: 100, high: 101, low: 99, close: 100, volume: 10,
        source: "BINANCE_SPOT"
      }]
    }) })
  }), /coverage below 99.5%/);
});

test("rejects low shared timestamp coverage even when each symbol passes individually", async () => {
  const shortStart = start;
  const shortEnd = shortStart + 2 * DAY + FIVE_MINUTES - 1;
  const rows = Array.from({ length: 2 * DAY / FIVE_MINUTES }, (_, index) => {
    const openTime = shortStart + index * FIVE_MINUTES;
    return {
      symbol: "BTCUSDT", timeframe: "5m", openTime,
      closeTime: openTime + FIVE_MINUTES - 1,
      open: 100, high: 101, low: 99, close: 100, volume: 10,
      source: "BINANCE_SPOT"
    };
  });
  await assert.rejects(() => runStoredSpotWalkForward({
    symbols: ["BTCUSDT", "ETHUSDT"],
    startTime: shortStart,
    endTime: shortEnd,
    warmupDays: 1,
    testDays: 1,
    fetchImpl: async (url) => {
      const symbol = new URL(url, "https://local.test").searchParams.get("symbol");
      const missing = symbol === "BTCUSDT" ? new Set([100, 200]) : new Set([300, 400]);
      const candles = rows
        .filter((_, index) => !missing.has(index))
        .map((candle) => ({ ...candle, symbol }));
      return { ok: true, json: async () => ({
        symbol, timeframe: "5m", source: "BINANCE_SPOT", candles
      }) };
    }
  }), /shared timestamps 99.306%/);
});

test("runs a complete out-of-sample Spot fold and reports coverage", async () => {
  const shortEnd = start + 2 * DAY + FIVE_MINUTES - 1;
  const candles = Array.from({ length: 2 * DAY / FIVE_MINUTES }, (_, index) => {
    const openTime = start + index * FIVE_MINUTES;
    return {
      symbol: "BTCUSDT", timeframe: "5m", openTime,
      closeTime: openTime + FIVE_MINUTES - 1,
      open: 100, high: 101, low: 99, close: 100, volume: 10,
      source: "BINANCE_SPOT"
    };
  });
  const report = await runStoredSpotWalkForward({
    symbols: ["BTCUSDT"],
    startTime: start,
    endTime: shortEnd,
    warmupDays: 1,
    testDays: 1,
    evaluator: () => ({ decision: "WAIT", status: "WAIT" }),
    fetchImpl: async () => ({ ok: true, json: async () => ({
      symbol: "BTCUSDT", timeframe: "5m", source: "BINANCE_SPOT", candles
    }) })
  });
  assert.equal(report.mode, "STORED_BINANCE_SPOT_WALK_FORWARD");
  assert.equal(report.summary.foldCount, 1);
  assert.equal(report.folds[0].coverage.BTCUSDT.coveragePct, 100);
  assert.equal(report.folds[0].coverage.sharedTimestamps.coveragePct, 100);
  assert.equal(report.folds[0].metrics.totalTrades, 0);
});
