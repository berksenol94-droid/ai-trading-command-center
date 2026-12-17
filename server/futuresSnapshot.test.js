import test from "node:test";
import assert from "node:assert/strict";
import { buildFuturesMarketSnapshot } from "./futuresSnapshot.js";

const NOW = 1_800_000_000_000;
const intervals = { "5m": 300000, "15m": 900000, "1h": 3600000, "4h": 14400000, "1d": 86400000 };

function rowsFor(interval) {
  const step = intervals[interval];
  const first = Math.floor((NOW - 60 * step) / step) * step;
  return Array.from({ length: 60 }, (_, index) => {
    const openTime = first + index * step;
    return [openTime, "100", "102", "99", "101", "10",
      openTime + step - 1, "1000", 10, "5", "500", "0"];
  });
}

test("builds Futures snapshot from closed contract candles and mark/funding context", async () => {
  const snapshot = await buildFuturesMarketSnapshot({
    now: () => NOW,
    fetchImpl: async (url) => {
      if (url.pathname.endsWith("/exchangeInfo")) {\n        return { ok: true, json: async () => ({ symbols: ["BTCUSDT", "ETHUSDT", "SOLUSDT", "WIFUSDT"].map((symbol) => ({\n          symbol, contractType: "PERPETUAL", status: "TRADING", filters: [\n            { filterType: "MARKET_LOT_SIZE", minQty: "0.001", maxQty: "100000", stepSize: "0.001" },\n            { filterType: "MIN_NOTIONAL", notional: "5" },\n            { filterType: "PRICE_FILTER", tickSize: "0.01" }\n          ]\n        })) }) };\n      }\n      if (url.pathname.endsWith("/markPriceKlines")) {
        return { ok: true, json: async () => rowsFor("5m") };
      }
      if (url.pathname.endsWith("/fundingRate")) {
        return { ok: true, json: async () => [{
          symbol: url.searchParams.get("symbol"), fundingTime: NOW - 8 * 3600000,
          fundingRate: "0.0001", markPrice: "101"
        }] };
      }
      if (url.pathname.endsWith("/premiumIndex")) {
        return { ok: true, json: async () => ({
          symbol: url.searchParams.get("symbol"), markPrice: "101",
          indexPrice: "100.9", lastFundingRate: "0.0001",
          nextFundingTime: String(NOW + 8 * 3600000), time: String(NOW)
        }) };
      }
      return { ok: true, json: async () => rowsFor(url.searchParams.get("interval")) };
    }
  });
  assert.equal(snapshot.market, "BINANCE_USDM_FUTURES");
  assert.equal(snapshot.safety.mode, "PAPER_ONLY");
  assert.equal(snapshot.safety.realOrdersEnabled, false);
  assert.equal(snapshot.symbols.length, 4);
  assert.equal(snapshot.symbols[0].markPrice, 101);\n  assert.equal(snapshot.symbols[0].filters.stepSize, 0.001);\n  assert.equal(snapshot.symbols[0].filters.minNotional, 5);
  assert.equal(snapshot.symbols[0].fundingRate, 0.0001);
  assert.equal(snapshot.symbols[0].markCandles.length, 60);
  assert.equal(snapshot.symbols[0].funding.length, 1);
  assert.equal(snapshot.symbols[0].timeframes["4h"].ema20 !== undefined, true);
});

test("fails closed when any Futures timeframe feed is unavailable", async () => {
  await assert.rejects(() => buildFuturesMarketSnapshot({
    now: () => NOW,
    fetchImpl: async (url) => {
      if (url.pathname.endsWith("/exchangeInfo")) {\n        return { ok: true, json: async () => ({ symbols: ["BTCUSDT", "ETHUSDT", "SOLUSDT", "WIFUSDT"].map((symbol) => ({ symbol, contractType: "PERPETUAL", status: "TRADING", filters: [\n          { filterType: "MARKET_LOT_SIZE", minQty: "0.001", maxQty: "100000", stepSize: "0.001" },\n          { filterType: "MIN_NOTIONAL", notional: "5" }, { filterType: "PRICE_FILTER", tickSize: "0.01" }\n        ] })) }) };\n      }\n      if (url.searchParams.get("interval") === "4h" && url.searchParams.get("symbol") === "WIFUSDT") {
        throw new Error("temporary outage");
      }
      if (url.pathname.endsWith("/markPriceKlines")) {
        return { ok: true, json: async () => rowsFor("5m") };
      }
      if (url.pathname.endsWith("/fundingRate")) {
        return { ok: true, json: async () => [] };
      }
      if (url.pathname.endsWith("/premiumIndex")) {
        return { ok: true, json: async () => ({
          symbol: url.searchParams.get("symbol"), markPrice: "101",
          indexPrice: "100.9", lastFundingRate: "0",
          nextFundingTime: String(NOW + 8 * 3600000), time: String(NOW)
        }) };
      }
      return { ok: true, json: async () => rowsFor(url.searchParams.get("interval")) };
    }
  }), /public data unavailable/);
});
