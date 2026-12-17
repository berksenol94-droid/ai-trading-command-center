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
  const all = Array.from({ length: 5 }, (_, index) => row(start + index * STEP));
  const batches = [];
  const calls = [];
  const report = await backfillFuturesMarketHistory({
    store: { async saveFuturesMarketBatch(batch) { batches.push(batch); return
      (batch.candles?.length || 0) + (batch.markCandles?.length || 0) + (batch.fundingRates?.length || 0); } },
    symbols: ["BTCUSDT"],
    days: 1,
    pageLimit: 2,
    now: () => NOW,
    fetchImpl: async (url) => {
      const parsed = new URL(url);
      calls.push(parsed.pathname);
      if (parsed.pathname.endsWith("/fundingRate")) {
        return { ok: true, json: async () => [{
          symbol: "BTCUSDT", fundingTime: start + 1,
          fundingRate: "0.0001", markPrice: "100"
        }] };
      }
      const from = Number(parsed.searchParams.get("startTime"));
      const page = all.filter((item) => item[0] >= from).slice(0, 2);
      return { ok: true, json: async () => page };
    },
    logger: { info() {} }
  });
  assert.equal(report.symbols.BTCUSDT.contractCandles, 5);
  assert.equal(report.symbols.BTCUSDT.markPriceCandles, 5);
  assert.equal(report.symbols.BTCUSDT.fundingRecords, 1);
  assert.equal(batches.length, 4);
  assert.ok(calls.includes("/fapi/v1/markPriceKlines"));
});

test("fails closed when contract and mark-price histories are misaligned", async () => {
  const start = Math.floor((NOW - 24 * 60 * 60 * 1000) / STEP) * STEP;
  await assert.rejects(() => backfillFuturesMarketHistory({
    store: { async saveFuturesMarketBatch() { throw new Error("must not persist"); } },
    symbols: ["BTCUSDT"],
    days: 1,
    pageLimit: 2,
    now: () => NOW,
    fetchImpl: async (url) => {
      if (url.pathname.endsWith("/fundingRate")) return { ok: true, json: async () => [] };
      const time = start + (url.pathname.endsWith("/markPriceKlines") ? STEP : 0);
      return { ok: true, json: async () => [row(time)] };
    },
    logger: { info() {} }
  }), /not aligned/);
});
