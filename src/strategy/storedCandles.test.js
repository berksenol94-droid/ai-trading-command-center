import test from "node:test";
import assert from "node:assert/strict";
import { loadStoredSpotCandles } from "./storedCandles.js";

const base = {
  symbol: "BTCUSDT", timeframe: "5m", openTime: 1_800_000_000_000,
  closeTime: 1_800_000_299_999, open: 100, high: 102, low: 99,
  close: 101, volume: 12.5, source: "BINANCE_SPOT"
};

test("loads persisted Spot candles into runBacktest-compatible symbol map", async () => {
  let request;
  const result = await loadStoredSpotCandles({
    symbols: ["BTCUSDT"],
    fromTime: 1_800_000_000_000,
    toTime: 1_800_001_000_000,
    fetchImpl: async (url, options) => {
      request = { url, options };
      return { ok: true, json: async () => ({
        symbol: "BTCUSDT", timeframe: "5m", source: "BINANCE_SPOT",
        candles: [{ ...base }]
      }) };
    }
  });
  assert.equal(result.BTCUSDT.length, 1);
  assert.equal(result.BTCUSDT[0].close, 101);
  assert.match(request.url, /symbol=BTCUSDT/);
  assert.equal(request.options.credentials, "same-origin");
});

test("rejects incomplete, duplicate, and non-Spot history payloads", async () => {
  const fetchPayload = (payload) => async () => ({ ok: true, json: async () => payload });
  const envelope = { symbol: "BTCUSDT", timeframe: "5m", source: "BINANCE_SPOT" };
  const args = { symbols: ["BTCUSDT"], fromTime: base.openTime, toTime: base.openTime + 300_000 };
  await assert.rejects(() => loadStoredSpotCandles({
    ...args, fetchImpl: fetchPayload({ ...envelope, candles: [{ ...base, closeTime: base.openTime + 10 }] })
  }), /failed validation/);
  await assert.rejects(() => loadStoredSpotCandles({
    ...args, fetchImpl: fetchPayload({ ...envelope, candles: [base, base] })
  }), /Duplicate/);
  await assert.rejects(() => loadStoredSpotCandles({
    ...args, fetchImpl: fetchPayload({ ...envelope, source: "OTHER", candles: [base] })
  }), /failed validation/);
  await assert.rejects(() => loadStoredSpotCandles({
    ...args,
    fromTime: base.openTime + 300_000,
    toTime: base.openTime + 600_000,
    fetchImpl: fetchPayload({ ...envelope, candles: [base] })
  }), /failed validation/);
});

test("rejects invalid request parameters and surfaces unauthorized API responses", async () => {
  await assert.rejects(() => loadStoredSpotCandles({
    symbols: ["BTCUSDT", "BTCUSDT"], fromTime: 1, toTime: 2
  }), /Invalid stored Spot candle request/);
  await assert.rejects(() => loadStoredSpotCandles({
    symbols: ["BTCUSDT"], fromTime: 1, toTime: 2,
    fetchImpl: async () => ({ ok: false, status: 401 })
  }), (error) => error.status === 401);
});
