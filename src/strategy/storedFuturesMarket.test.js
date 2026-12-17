import test from "node:test";
import assert from "node:assert/strict";
import { loadStoredFuturesMarketData } from "./storedFuturesMarket.js";

const START = 1_800_000_000_000;
const STEP = 300000;
function candle(openTime, source) {
  return {
    symbol: "BTCUSDT", timeframe: "5m", openTime, closeTime: openTime + STEP - 1,
    open: 100, high: 102, low: 99, close: 101,
    source
  };
}

test("loads and paginates Futures contract, mark and funding histories", async () => {
  const contract = Array.from({ length: 3 }, (_, i) => {
    const item = candle(START + i * STEP, "BINANCE_USDM_FUTURES");
    return { ...item, volume: 10, quoteVolume: 1000, tradeCount: 5,
      takerBuyBaseVolume: 4, takerBuyQuoteVolume: 400 };
  });
  const marks = Array.from({ length: 3 }, (_, i) => candle(START + i * STEP, "BINANCE_USDM_MARK_PRICE"));
  const calls = [];
  const report = await loadStoredFuturesMarketData({
    symbols: ["BTCUSDT"],
    fromTime: START,
    toTime: START + 3 * STEP - 1,
    pageLimit: 2,
    fetchImpl: async (url) => {
      const parsed = new URL(url, "https://local.test");
      const endpoint = parsed.pathname;
      calls.push({ endpoint, from: Number(parsed.searchParams.get("from")) });
      if (endpoint.endsWith("/funding")) {
        return { ok: true, json: async () => ({
          symbol: "BTCUSDT", source: "BINANCE_USDM_FUTURES",
          funding: [{ symbol: "BTCUSDT", fundingTime: START + 1,
            fundingRate: 0.0001, markPrice: 100, source: "BINANCE_USDM_FUTURES" }]
        }) };
      }
      const isMark = endpoint.endsWith("/mark-candles");
      const source = isMark ? "BINANCE_USDM_MARK_PRICE" : "BINANCE_USDM_FUTURES";
      const rows = isMark ? marks : contract;
      const from = Number(parsed.searchParams.get("from"));
      const page = rows.filter((item) => item.openTime >= from).slice(0, 2);
      return { ok: true, json: async () => ({
        symbol: "BTCUSDT", timeframe: "5m", source, candles: page
      }) };
    }
  });
  assert.equal(report.candlesBySymbol.BTCUSDT.length, 3);
  assert.equal(report.markPriceCandlesBySymbol.BTCUSDT.length, 3);
  assert.equal(report.derivativesBySymbol.BTCUSDT.funding.length, 1);
  assert.ok(calls.some((call) => call.endpoint.endsWith("/candles") && call.from === START + 2 * STEP));
  assert.ok(calls.some((call) => call.endpoint.endsWith("/mark-candles") && call.from === START + 2 * STEP));
});

test("rejects malformed or mixed-source Futures history and invalid caps", async () => {
  await assert.rejects(() => loadStoredFuturesMarketData({
    symbols: ["BTCUSDT"], fromTime: START, toTime: START + STEP,
    fetchImpl: async () => ({ ok: true, json: async () => ({
      symbol: "BTCUSDT", timeframe: "5m", source: "BINANCE_SPOT", candles: []
    }) })
  }), /failed validation/);
  await assert.rejects(() => loadStoredFuturesMarketData({
    symbols: ["BTCUSDT"], fromTime: START, toTime: START + STEP,
    maxCandlesPerSymbol: 50001
  }), /Invalid stored/);
});
