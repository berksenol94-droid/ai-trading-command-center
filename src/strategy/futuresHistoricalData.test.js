import test from "node:test";
import assert from "node:assert/strict";
import { fetchFuturesHistoricalData, buildFuturesHistoricalSignals, isValidFuturesCandle, normalizeFundingSettlementRows, normalizeFuturesKlineRow } from "./futuresHistoricalData.js";

const INTERVAL = 300000;
const T = Date.UTC(2026, 0, 1);
const row = (openTime, price = 100) => [
  openTime, String(price), String(price + 1), String(price - 1),
  String(price + 0.2), "10", openTime + INTERVAL - 1
];
function response(data, ok = true, status = 200) {
  return { ok, status, json: async () => data };
}
const exchangeInfo = (symbol = "BTCUSDT") => ({
  symbols: [{
    symbol, status: "TRADING", contractType: "PERPETUAL",
    quoteAsset: "USDT", marginAsset: "USDT",
    filters: [
      { filterType: "PRICE_FILTER", minPrice: "0.01", maxPrice: "1000000", tickSize: "0.01" },
      { filterType: "LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "1000" },
      { filterType: "MIN_NOTIONAL", notional: "5" }
    ]
  }]
});

test("fetches and validates contract, mark-price and funding history using public endpoints", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(new URL(url));
    const parsed = new URL(url);
    if (parsed.pathname.endsWith("/exchangeInfo")) return response(exchangeInfo());
    if (parsed.pathname.endsWith("/fundingRate")) {
      return response([{ fundingTime: T + INTERVAL, fundingRate: "0.0001", markPrice: "100" }]);
    }
    return response(Array.from({ length: 6 }, (_, index) => row(T + index * INTERVAL)));
  };
  const result = await fetchFuturesHistoricalData({
    symbols: ["BTCUSDT"], startTime: T, endTime: T + INTERVAL * 2 - 1, fetchImpl
  });
  assert.equal(result.source, "BINANCE_USDM_PUBLIC_HISTORICAL");
  assert.equal(result.candlesBySymbol.BTCUSDT.length, 2);
  assert.equal(result.markPriceCandlesBySymbol.BTCUSDT.length, 2);
  assert.equal(result.fundingBySymbol.BTCUSDT[0].fundingRate, 0.0001);
  assert.equal(result.contractInfoBySymbol.BTCUSDT.contractType, "PERPETUAL");
  assert.equal(result.contractInfoBySymbol.BTCUSDT.stepSize, 0.001);
  assert.equal(result.contractInfoBySymbol.BTCUSDT.minPrice, 0.01);
  assert.equal(result.contractInfoBySymbol.BTCUSDT.maxPrice, 1000000);
  assert.equal(result.contractInfoBySymbol.BTCUSDT.maxNotional, null);
  assert.equal(calls.length, 4);
  assert.ok(calls.some((url) => url.pathname === "/fapi/v1/markPriceKlines"));
});

test("paginates klines and funding without duplicate timestamps", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    const parsed = new URL(url);
    calls.push(parsed);
    if (parsed.pathname.endsWith("/exchangeInfo")) return response(exchangeInfo("ETHUSDT"));
    if (parsed.pathname.endsWith("/fundingRate")) {
      const start = Number(parsed.searchParams.get("startTime"));
      return response(start <= T ? [
        { fundingTime: T + 10, fundingRate: "0.001", markPrice: "100" },
        { fundingTime: T + 20, fundingRate: "0.002", markPrice: "101" }
      ] : [{ fundingTime: T + 20, fundingRate: "0.002", markPrice: "101" }]);
    }
    const start = Number(parsed.searchParams.get("startTime"));
    if (start <= T) return response([row(T), row(T + INTERVAL)]);
    return response([row(T + INTERVAL), row(T + INTERVAL * 2)]);
  };
  const result = await fetchFuturesHistoricalData({
    symbols: ["ETHUSDT"], startTime: T, endTime: T + INTERVAL * 3 - 1,
    candleLimit: 2, fundingLimit: 1, includeMarkPrice: false, minCoveragePct: 99,
    fetchImpl
  });
  assert.equal(result.candlesBySymbol.ETHUSDT.length, 3);
  assert.equal(result.fundingBySymbol.ETHUSDT.length, 2);
  assert.ok(calls.some((url) => Number(url.searchParams.get("startTime")) > T));
});

test("fails closed when historical candle coverage is below threshold", async () => {
  const fetchImpl = async (url) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/exchangeInfo")) return response(exchangeInfo());
    if (path.endsWith("/fundingRate")) return response([]);
    return response([row(T)]);
  };
  await assert.rejects(() => fetchFuturesHistoricalData({
    symbols: ["BTCUSDT"], startTime: T, endTime: T + INTERVAL * 3 - 1,
    fetchImpl, includeMarkPrice: false, minCoveragePct: 99.5
  }), /coverage is/);
});

test("rejects invalid symbols, intervals, ranges and page limits", async () => {
  const fetchImpl = async () => response([]);
  await assert.rejects(() => fetchFuturesHistoricalData({ symbols: ["BTCUSDC"], startTime: T, endTime: T + 1, fetchImpl }), /symbols/);
  await assert.rejects(() => fetchFuturesHistoricalData({ symbols: ["BTCUSDT"], interval: "2m", startTime: T, endTime: T + 1, fetchImpl }), /interval/);
  await assert.rejects(() => fetchFuturesHistoricalData({ symbols: ["BTCUSDT"], startTime: T, endTime: T, fetchImpl }), /time range/);
  await assert.rejects(() => fetchFuturesHistoricalData({ symbols: ["BTCUSDT"], startTime: T, endTime: T + 1, candleLimit: 2000, fetchImpl }), /page limits/);
});

test("signal adapter never creates a decision before sufficient closed higher-timeframe history", () => {
  const candles = Array.from({ length: 120 }, (_, i) => {
    const openTime = T + i * INTERVAL;
    const price = 100 + i * 0.1;
    return { openTime, closeTime: openTime + INTERVAL - 1, open: price, high: price + 0.2,
      low: price - 0.2, close: price + 0.1, volume: 10 };
  });
  const result = buildFuturesHistoricalSignals({ candlesBySymbol: { BTCUSDT: candles } });
  assert.equal(result.diagnosticsBySymbol.BTCUSDT.evaluated, 120);
  assert.equal(result.signalModel, "DETERMINISTIC_MULTI_TIMEFRAME_CLOSED_CANDLE");
  assert.ok(result.signalsBySymbol.BTCUSDT.every((signal) => signal.signalCandleCloseTime <= candles.at(-1).closeTime));
});

test("historical signal prefixes are unchanged when later candles are appended", () => {
  const candles = Array.from({ length: 3000 }, (_, i) => {
    const openTime = T + i * INTERVAL;
    const price = 100 + i * 0.01 + Math.sin(i / 7) * 0.08;
    return {
      openTime, closeTime: openTime + INTERVAL - 1,
      open: price, high: price + 0.2, low: price - 0.2,
      close: price + 0.05, volume: 10
    };
  });
  const prefix = candles.slice(0, 2700);
  const prefixResult = buildFuturesHistoricalSignals({ candlesBySymbol: { BTCUSDT: prefix } });
  const fullResult = buildFuturesHistoricalSignals({ candlesBySymbol: { BTCUSDT: candles } });
  const cutoff = prefix.at(-1).closeTime;
  const laterFiltered = fullResult.signalsBySymbol.BTCUSDT
    .filter((signal) => signal.signalCandleCloseTime <= cutoff);
  assert.ok(prefixResult.signalsBySymbol.BTCUSDT.length > 0);
  assert.deepEqual(laterFiltered, prefixResult.signalsBySymbol.BTCUSDT);
});


test("historical contract filters reject null, blank and boolean numeric coercions", async () => {
  const mutations = [
    (info) => { info.symbols[0].filters[0].tickSize = true; },
    (info) => { info.symbols[0].filters[0].maxPrice = null; },
    (info) => { info.symbols[0].filters[1].stepSize = null; },
    (info) => { info.symbols[0].filters[1].minQty = " "; },
    (info) => { info.symbols[0].filters[1].maxQty = false; },
    (info) => { info.symbols[0].filters[2].notional = ""; }
  ];
  for (const mutate of mutations) {
    const fetchImpl = async (url) => {
      if (new URL(url).pathname.endsWith("/exchangeInfo")) {
        const info = exchangeInfo();
        mutate(info);
        return response(info);
      }
      return response([]);
    };
    await assert.rejects(() => fetchFuturesHistoricalData({
      symbols: ["BTCUSDT"], startTime: T, endTime: T + INTERVAL * 2 - 1,
      fetchImpl, includeMarkPrice: false
    }), /inactive, non-USDT perpetual or incomplete exchange filter set/);
  }
});

test("rejects symbols that are not active USDⓈ-M USDT perpetual contracts", async () => {
  const fetchImpl = async (url) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/exchangeInfo")) {
      const info = exchangeInfo();
      info.symbols[0].contractType = "CURRENT_QUARTER";
      return response(info);
    }
    return response([]);
  };
  await assert.rejects(() => fetchFuturesHistoricalData({
    symbols: ["BTCUSDT"], startTime: T, endTime: T + INTERVAL * 2 - 1,
    fetchImpl, includeMarkPrice: false
  }), /inactive, non-USDT perpetual or incomplete exchange filter set/);
});

test("rejects misaligned historical candle timestamps and invalid coverage thresholds", async () => {
  const fetchImpl = async (url) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/exchangeInfo")) return response(exchangeInfo());
    if (path.endsWith("/fundingRate")) return response([]);
    return response([row(T + 1)]);
  };
  await assert.rejects(() => fetchFuturesHistoricalData({
    symbols: ["BTCUSDT"], startTime: T, endTime: T + INTERVAL - 1,
    fetchImpl, includeMarkPrice: false, minCoveragePct: 99.5
  }), /coverage is/);
  await assert.rejects(() => fetchFuturesHistoricalData({
    symbols: ["BTCUSDT"], startTime: T, endTime: T + INTERVAL - 1,
    fetchImpl, minCoveragePct: 80
  }), /coverage must be between 95 and 100/);
});


test("strict candle validator rejects impossible OHLC envelopes, bad cadence and open candles", () => {
  const valid = { openTime: T, closeTime: T + INTERVAL - 1, open: 100, high: 102,
    low: 99, close: 101, volume: 10 };
  assert.equal(isValidFuturesCandle(valid, INTERVAL, T + INTERVAL), true);
  assert.equal(isValidFuturesCandle({ ...valid, high: 99.5 }, INTERVAL, T + INTERVAL), false);
  assert.equal(isValidFuturesCandle({ ...valid, low: 101.5 }, INTERVAL, T + INTERVAL), false);
  assert.equal(isValidFuturesCandle({ ...valid, volume: -1 }, INTERVAL, T + INTERVAL), false);
  assert.equal(isValidFuturesCandle({ ...valid, openTime: T + 1 }, INTERVAL, T + INTERVAL), false);
  assert.equal(isValidFuturesCandle(valid, INTERVAL, T + INTERVAL - 1), false);
});

test("historical scanner drops malformed and duplicate 5m candles before indicator calculation", () => {
  const candles = Array.from({ length: 120 }, (_, i) => {
    const openTime = T + i * INTERVAL;
    const price = 100 + i * 0.1;
    return { openTime, closeTime: openTime + INTERVAL - 1, open: price, high: price + 0.2,
      low: price - 0.2, close: price + 0.1, volume: 10 };
  });
  candles.push({ ...candles[10], high: candles[10].open - 1 });
  candles.push({ ...candles[11], volume: -10 });
  const result = buildFuturesHistoricalSignals({ candlesBySymbol: { BTCUSDT: candles } });
  assert.equal(result.diagnosticsBySymbol.BTCUSDT.candles, 120);
  assert.equal(result.diagnosticsBySymbol.BTCUSDT.evaluated, 120);
});


test("funding history rejects null, empty, non-integer timestamps and missing settlement mark prices", async () => {
  const fetchImpl = async (url) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/exchangeInfo")) return response(exchangeInfo());
    if (path.endsWith("/fundingRate")) return response([
      { fundingTime: T + INTERVAL, fundingRate: null, markPrice: "100" },
      { fundingTime: T + INTERVAL * 2, fundingRate: "", markPrice: "100" },
      { fundingTime: T + INTERVAL * 3 + 0.5, fundingRate: "0.001", markPrice: "100" },
      { fundingTime: T + INTERVAL * 4, fundingRate: "0.001", markPrice: null },
      { fundingTime: T + INTERVAL * 5, fundingRate: "0.001", markPrice: "100" }
    ]);
    return response([row(T), row(T + INTERVAL)]);
  };
  const result = await fetchFuturesHistoricalData({
    symbols: ["BTCUSDT"], startTime: T, endTime: T + INTERVAL * 6 - 1,
    fetchImpl, includeMarkPrice: false, minCoveragePct: 99
  });
  assert.deepEqual(result.fundingBySymbol.BTCUSDT, [{
    fundingTime: T + INTERVAL * 5, fundingRate: 0.001, markPrice: 100
  }]);
});



test("historical kline row normalization rejects coercible malformed fields and fractional timestamps", () => {
  const valid = row(T);
  assert.deepEqual(normalizeFuturesKlineRow(valid, INTERVAL), {
    openTime: T, open: 100, high: 101, low: 99, close: 100.2,
    volume: 10, closeTime: T + INTERVAL - 1
  });
  for (const malformed of [null, false, true, "", "   "]) {
    const badPrice = [...valid];
    badPrice[1] = malformed;
    assert.equal(normalizeFuturesKlineRow(badPrice, INTERVAL), null);
    const badVolume = [...valid];
    badVolume[5] = malformed;
    assert.equal(normalizeFuturesKlineRow(badVolume, INTERVAL), null);
    const badTimestamp = [...valid];
    badTimestamp[0] = malformed;
    assert.equal(normalizeFuturesKlineRow(badTimestamp, INTERVAL), null);
  }
  const fractionalOpen = [...valid];
  fractionalOpen[0] = T + 0.5;
  assert.equal(normalizeFuturesKlineRow(fractionalOpen, INTERVAL), null);
  const fractionalClose = [...valid];
  fractionalClose[6] = T + INTERVAL - 0.5;
  assert.equal(normalizeFuturesKlineRow(fractionalClose, INTERVAL), null);
});

test("normalizes dashboard funding rows without accepting null, blank or boolean coercions", () => {
  const rows = normalizeFundingSettlementRows([
    { fundingTime: T + 10, fundingRate: "0.001", markPrice: "100" },
    { fundingTime: T + 20, fundingRate: null, markPrice: "100" },
    { fundingTime: T + 30, fundingRate: "   ", markPrice: "100" },
    { fundingTime: T + 40, fundingRate: false, markPrice: "100" },
    { fundingTime: T + 50, fundingRate: "0.001", markPrice: null },
    { fundingTime: T + 60, fundingRate: "0.001", markPrice: " " },
    { fundingTime: T + 70.5, fundingRate: "0.001", markPrice: "100" },
    { fundingTime: "", fundingRate: "0.001", markPrice: "100" },
    { fundingTime: T + 80, fundingRate: "0.002", markPrice: "101" },
    { fundingTime: T + 80, fundingRate: "0.003", markPrice: "102" }
  ]);

  assert.deepEqual(rows, [
    { fundingTime: T + 10, fundingRate: 0.001, markPrice: 100 },
    { fundingTime: T + 80, fundingRate: 0.003, markPrice: 102 }
  ]);
});
