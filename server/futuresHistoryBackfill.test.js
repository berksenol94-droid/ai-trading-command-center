import test from "node:test";
import assert from "node:assert/strict";
import { backfillFuturesMarketHistory } from "./futuresHistoryBackfill.js";

const NOW = 1_800_000_000_000;
const STEP = 300000;
function row(openTime) {
  return [openTime, "100", "102", "99", "101", "10",
    openTime + STEP - 1, "1000", 10, "5", "500", "0"];
}

test("backfills contract and mark candles in aligned pages plus funding settlements", async () => {
  const start = Math.floor((NOW - 24 * 60 * 60 * 1000) / STEP) * STEP;
  const all = Array.from({ length: 288 }, (_, index) => row(start + index * STEP));
  const batches = [];
  const calls = [];
  const report = await backfillFuturesMarketHistory({
    store: { async saveFuturesMarketBatch(batch) { batches.push(batch); return
      (batch.candles?.length || 0) + (batch.markCandles?.length || 0) + (batch.fundingRates?.length || 0); } },
    symbols: ["BTCUSDT"],
    days: 1,
    pageLimit: 100,
    now: () => NOW,
    fetchImpl: async (url) => {
      const parsed = new URL(url);
      calls.push(parsed.pathname);
      if (parsed.pathname.endsWith("/fundingRate")) {
        return { ok: true, json: async () => [0, 1, 2].map((index) => ({
          symbol: "BTCUSDT", fundingTime: start + 1 + index * 8 * 60 * 60 * 1000,
          fundingRate: "0.0001", markPrice: "100"
        })) };
      }
      const from = Number(parsed.searchParams.get("startTime"));
      const page = all.filter((item) => item[0] >= from).slice(0, 100);
      return { ok: true, json: async () => page };
    },
    logger: { info() {} }
  });
  assert.equal(report.symbols.BTCUSDT.contractCandles, 288);
  assert.equal(report.symbols.BTCUSDT.markPriceCandles, 288);
  assert.equal(report.symbols.BTCUSDT.fundingRecords, 3);
  assert.equal(batches.length, 4);
  assert.equal(report.symbols.BTCUSDT.pages, 3);
  assert.ok(calls.includes("/fapi/v1/markPriceKlines"));
});

test("fails closed when contract and mark-price histories are misaligned", async () => {
  const start = Math.floor((NOW - 24 * 60 * 60 * 1000) / STEP) * STEP;
  await assert.rejects(() => backfillFuturesMarketHistory({
    store: { async saveFuturesMarketBatch() { throw new Error("must not persist"); } },
    symbols: ["BTCUSDT"],
    days: 1,
    pageLimit: 100,
    now: () => NOW,
    fetchImpl: async (url) => {
      if (url.pathname.endsWith("/fundingRate")) return { ok: true, json: async () => [] };
      const time = start + (url.pathname.endsWith("/markPriceKlines") ? STEP : 0);
      return { ok: true, json: async () => [row(time)] };
    },
    logger: { info() {} }
  }), /not aligned/);
});

test("rejects a Futures backfill with less than 99.5 percent closed candle coverage", async () => {
  const start = Math.floor((NOW - 24 * 60 * 60 * 1000) / STEP) * STEP;
  const incomplete = Array.from({ length: 286 }, (_, index) => row(start + index * STEP));
  await assert.rejects(() => backfillFuturesMarketHistory({
    store: { async saveFuturesMarketBatch() { return 572; } },
    symbols: ["BTCUSDT"],
    days: 1,
    pageLimit: 1000,
    now: () => NOW,
    fetchImpl: async (url) => {
      if (url.pathname.endsWith("/fundingRate")) return { ok: true, json: async () => [{
        symbol: "BTCUSDT", fundingTime: start + 1, fundingRate: "0.0001", markPrice: "100"
      }] };
      return { ok: true, json: async () => incomplete };
    },
    logger: { info() {} }
  }), /coverage below 99.5%/);
});

test("skips startup backfill when persisted Futures history already meets coverage thresholds", async () => {
  let fetchCalls = 0;
  const report = await backfillFuturesMarketHistory({
    store: {
      async saveFuturesMarketBatch() { throw new Error("complete history must not be rewritten"); },
      async getFuturesHistoryCoverage() {
        return { contractCandles: 288, markPriceCandles: 288, fundingRecords: 3 };
      }
    },
    symbols: ["BTCUSDT"],
    days: 1,
    now: () => NOW,
    fetchImpl: async () => { fetchCalls += 1; throw new Error("no network call expected"); }
  });
  assert.equal(report.symbols.BTCUSDT.skipped, true);
  assert.equal(report.symbols.BTCUSDT.pages, 0);
  assert.equal(fetchCalls, 0);
});
