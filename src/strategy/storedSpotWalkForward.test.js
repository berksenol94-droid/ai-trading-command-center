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
