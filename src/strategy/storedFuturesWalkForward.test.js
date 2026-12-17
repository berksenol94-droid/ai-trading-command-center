import test from "node:test";
import assert from "node:assert/strict";
import { runStoredFuturesWalkForward, FIVE_MINUTES } from "./storedFuturesWalkForward.js";

const DAY = 24 * 60 * 60 * 1000;
const START = 1_800_000_000_000;
const TOTAL = 2 * DAY / FIVE_MINUTES;

function makeHistory(missingContract = 0) {
  const candles = Array.from({ length: TOTAL }, (_, index) => {
    const openTime = START + index * FIVE_MINUTES;
    return {
      symbol: "BTCUSDT", timeframe: "5m", openTime,
      closeTime: openTime + FIVE_MINUTES - 1,
      open: 100, high: 101, low: 99, close: 100,
      volume: 10, quoteVolume: 1000, tradeCount: 10,
      takerBuyBaseVolume: 5, takerBuyQuoteVolume: 500,
      source: "BINANCE_USDM_FUTURES"
    };
  });
  const marks = candles.map((item) => ({
    symbol: item.symbol, timeframe: item.timeframe,
    openTime: item.openTime, closeTime: item.closeTime,
    open: 100, high: 101, low: 99, close: 100,
    source: "BINANCE_USDM_MARK_PRICE"
  }));
  const funding = [{
    symbol: "BTCUSDT", fundingTime: START + DAY,
    fundingRate: 0.0001, markPrice: 100, source: "BINANCE_USDM_FUTURES"
  }];
  return { candles: candles.slice(missingContract), marks, funding };
}

function fetchHistory(history) {
  return async (url) => {
    const parsed = new URL(url, "https://local.test");
    if (parsed.pathname.endsWith("/funding")) {
      return { ok: true, json: async () => ({
        symbol: "BTCUSDT", source: "BINANCE_USDM_FUTURES", funding: history.funding
      }) };
    }
    const isMark = parsed.pathname.endsWith("/mark-candles");
    return { ok: true, json: async () => ({
      symbol: "BTCUSDT", timeframe: "5m",
      source: isMark ? "BINANCE_USDM_MARK_PRICE" : "BINANCE_USDM_FUTURES",
      candles: isMark ? history.marks : history.candles
    }) };
  };
}

test("runs one complete Futures walk-forward fold with contract, mark and funding data", async () => {
  const report = await runStoredFuturesWalkForward({
    symbols: ["BTCUSDT"],
    startTime: START,
    endTime: START + 2 * DAY - 1,
    warmupDays: 1,
    testDays: 1,
    fetchImpl: fetchHistory(makeHistory()),
    evaluator: () => ({ decision: "WAIT", status: "WAIT" })
  });
  assert.equal(report.mode, "STORED_BINANCE_USDM_FUTURES_WALK_FORWARD");
  assert.equal(report.settings.maxLeverage, 5);
  assert.equal(report.folds.length, 1);
  assert.equal(report.folds[0].coverage.BTCUSDT.contractCoveragePct, 100);
  assert.equal(report.folds[0].coverage.BTCUSDT.markCoveragePct, 100);
  assert.equal(report.folds[0].coverage.BTCUSDT.fundingRecords, 1);
});

test("fails closed on insufficient Futures contract candle coverage", async () => {
  await assert.rejects(() => runStoredFuturesWalkForward({
    symbols: ["BTCUSDT"],
    startTime: START,
    endTime: START + 2 * DAY - 1,
    warmupDays: 1,
    testDays: 1,
    fetchImpl: fetchHistory(makeHistory(10))
  }), /coverage below 99.5%/);
});

test("fails closed when a Futures fold has no funding settlements", async () => {
  const history = makeHistory();
  history.funding = [];
  await assert.rejects(() => runStoredFuturesWalkForward({
    symbols: ["BTCUSDT"],
    startTime: START,
    endTime: START + 2 * DAY - 1,
    warmupDays: 1,
    testDays: 1,
    fetchImpl: fetchHistory(history)
  }), /fundingRecords=0/);
});

test("validates complete candle-aligned Futures walk-forward ranges", async () => {
  await assert.rejects(() => runStoredFuturesWalkForward({
    startTime: START + 1, endTime: START + 2 * DAY - 1
  }), /align to complete 5m candles/);
});
