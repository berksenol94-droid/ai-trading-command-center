import test from "node:test";
import assert from "node:assert/strict";
import {
  FUTURES_MARKET_HOSTS,
  fetchPublicFuturesJson,
  parseClosedFuturesCandles,
  parseFuturesMarkPrice,
  parseFuturesFundingRates
} from "./futuresMarket.js";

const NOW = 1_800_000_000_000;
function row(openTime, overrides = {}) {
  return [
    openTime, "100", "102", "99", "101", "12.5",
    openTime + 299999, "1250", 42, "6.5", "650", "0"
  ].map((value, index) => overrides[index] ?? value);
}

test("parses only complete closed Binance USD-M Futures candles and retains taker-flow fields", () => {
  const candles = parseClosedFuturesCandles([
    row(NOW - 600000),
    row(NOW - 300000),
    row(NOW),
    row(NOW - 900000, { 4: "-1" }),
    row(NOW - 1200000, { 6: NOW - 1199000 })
  ], "BTCUSDT", NOW);
  assert.equal(candles.length, 2);
  assert.equal(candles[0].source, "BINANCE_USDM_FUTURES");
  assert.equal(candles[0].quoteVolume, 1250);
  assert.equal(candles[0].tradeCount, 42);
  assert.equal(candles[0].takerBuyBaseVolume, 6.5);
});

test("rejects malformed kline payloads and unsupported symbols", () => {
  assert.throws(() => parseClosedFuturesCandles({}, "BTCUSDT", NOW), /Invalid/);
  assert.throws(() => parseClosedFuturesCandles([], "UNKNOWNUSDT", NOW), /Invalid/);
  assert.equal(parseClosedFuturesCandles([row(NOW - 300000, { 9: "99" })], "BTCUSDT", NOW).length, 0);
});

test("validates mark price and historical funding records", () => {
  const mark = parseFuturesMarkPrice({
    symbol: "BTCUSDT", markPrice: "101", indexPrice: "100.9",
    lastFundingRate: "0.0001", nextFundingTime: String(NOW + 8 * 3600000),
    time: String(NOW)
  }, "BTCUSDT", NOW);
  assert.equal(mark.markPrice, 101);
  assert.equal(mark.source, "BINANCE_USDM_FUTURES");
  assert.throws(() => parseFuturesMarkPrice({
    symbol: "ETHUSDT", markPrice: "1", indexPrice: "1",
    lastFundingRate: "0", nextFundingTime: "1", time: String(NOW)
  }, "BTCUSDT", NOW), /Invalid/);

  const funding = parseFuturesFundingRates([
    { symbol: "BTCUSDT", fundingTime: NOW - 1, fundingRate: "0.0001", markPrice: "100" },
    { symbol: "BTCUSDT", fundingTime: NOW + 1, fundingRate: "0.0001", markPrice: "100" },
    { symbol: "ETHUSDT", fundingTime: NOW - 1, fundingRate: "0.0001", markPrice: "100" }
  ], "BTCUSDT", NOW);
  assert.equal(funding.length, 1);
  assert.equal(funding[0].fundingTime, NOW - 1);
});

test("public futures fetcher restricts paths and falls back across public hosts", async () => {
  const calls = [];
  const result = await fetchPublicFuturesJson("/fapi/v1/ping", {}, async (url) => {
    calls.push(url.origin);
    if (calls.length === 1) return { ok: false, status: 503 };
    return { ok: true, json: async () => ({ ok: true }) };
  });
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(calls, FUTURES_MARKET_HOSTS.slice(0, 2));
  await assert.rejects(() => fetchPublicFuturesJson("/api/v3/klines"), /Invalid/);
});

test("parses closed historical mark-price candles separately from contract candles", async () => {
  const { parseClosedFuturesMarkCandles } = await import("./futuresMarket.js");
  const rows = [
    [NOW - 300000, "100", "102", "99", "101", "0", NOW - 1],
    [NOW, "100", "102", "99", "101", "0", NOW + 299999]
  ];
  const marks = parseClosedFuturesMarkCandles(rows, "BTCUSDT", NOW);
  assert.equal(marks.length, 1);
  assert.equal(marks[0].source, "BINANCE_USDM_MARK_PRICE");
  assert.equal(marks[0].close, 101);
});
