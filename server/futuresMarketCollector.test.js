import test from "node:test";
import assert from "node:assert/strict";
import { createFuturesMarketCollector } from "./futuresMarketCollector.js";

const NOW = 1_800_000_000_000;
function kline(openTime) {
  return [openTime, "100", "102", "99", "101", "12.5",
    openTime + 299999, "1250", 42, "6.5", "650", "0"];
}

test("collector atomically saves closed Futures candles, funding and mark snapshots", async () => {
  let savedBatch;
  const collector = createFuturesMarketCollector({
    store: { async saveFuturesMarketBatch(batch) { savedBatch = batch; return 4; } },
    symbols: ["BTCUSDT"],
    now: () => NOW,
    fetchImpl: async (url) => {
      const path = url.pathname;
      if (path.endsWith("/klines")) {
        return { ok: true, json: async () => [
          kline(NOW - 600000), kline(NOW - 300000), kline(NOW)
        ] };
      }
      if (path.endsWith("/markPriceKlines")) {
        return { ok: true, json: async () => [kline(NOW - 300000), kline(NOW)] };
      }
      if (path.endsWith("/premiumIndex")) {
        return { ok: true, json: async () => ({
          symbol: "BTCUSDT", markPrice: "101", indexPrice: "100.9",
          lastFundingRate: "0.0001", nextFundingTime: String(NOW + 8 * 3600000),
          time: String(NOW)
        }) };
      }
      if (path.endsWith("/fundingRate")) {
        return { ok: true, json: async () => [
          { symbol: "BTCUSDT", fundingTime: NOW - 1, fundingRate: "0.0001", markPrice: "100" }
        ] };
      }
      throw new Error("unexpected endpoint");
    },
    logger: { warn() {} }
  });
  const result = await collector.runOnce();
  assert.equal(result.error, undefined, result.error);
  assert.equal(result.fetched, 2);
  assert.equal(result.fundingRecords, 1);
  assert.equal(savedBatch.markCandles.length, 1);
  assert.equal(savedBatch.markCandles[0].source, "BINANCE_USDM_MARK_PRICE");
  assert.equal(result.markSnapshots, 1);
  assert.equal(result.saved, 4);
  assert.equal(savedBatch.candles[0].source, "BINANCE_USDM_FUTURES");
  assert.equal(savedBatch.fundingRates.length, 1);
  assert.equal(savedBatch.markPrices.length, 1);
});

test("collector fails closed if any Futures market feed fails", async () => {
  let saved = false;
  const collector = createFuturesMarketCollector({
    store: { async saveFuturesMarketBatch() { saved = true; return 0; } },
    symbols: ["BTCUSDT", "ETHUSDT"],
    now: () => NOW,
    fetchImpl: async (url) => {
      if (url.searchParams.get("symbol") === "ETHUSDT" && url.pathname.endsWith("/premiumIndex")) {
        throw new Error("mark feed outage");
      }
      if (url.pathname.endsWith("/klines")) {
        return { ok: true, json: async () => [kline(NOW - 300000)] };
      }
      if (url.pathname.endsWith("/premiumIndex")) {
        return { ok: true, json: async () => ({
          symbol: "BTCUSDT", markPrice: "101", indexPrice: "100.9",
          lastFundingRate: "0.0001", nextFundingTime: String(NOW + 8 * 3600000),
          time: String(NOW)
        }) };
      }
      return { ok: true, json: async () => [] };
    },
    logger: { warn() {} }
  });
  const result = await collector.runOnce();
  assert.match(result.error, /mark feed outage/);
  assert.equal(saved, false);
});

test("collector rejects unsupported symbols and overlapping or stopped runs", async () => {
  const store = { async saveFuturesMarketBatch() { return 0; } };
  assert.throws(() => createFuturesMarketCollector({ store, symbols: ["UNKNOWNUSDT"] }), /supported/);
  assert.throws(() => createFuturesMarketCollector({ store, intervalMs: 1000 }), /at least 10 seconds/);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const collector = createFuturesMarketCollector({
    store,
    symbols: ["BTCUSDT"],
    now: () => NOW,
    fetchImpl: async () => { await gate; return { ok: true, json: async () => [] }; },
    logger: { warn() {} }
  });
  const first = collector.runOnce();
  assert.deepEqual(await collector.runOnce(), { skipped: true, saved: 0 });
  collector.stop();
  release();
  await first;
  assert.deepEqual(await collector.runOnce(), { skipped: true, saved: 0 });
});
