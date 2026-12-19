import test from "node:test";
import assert from "node:assert/strict";
import { normalizeUsdtPerpetualFilters } from "./futuresMarketData.js";

const valid = {
  symbol: "BTCUSDT",
  status: "TRADING",
  contractType: "PERPETUAL",
  quoteAsset: "USDT",
  marginAsset: "USDT",
  filters: [
    { filterType: "PRICE_FILTER", tickSize: "0.10" },
    { filterType: "MARKET_LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "100" },
    { filterType: "MIN_NOTIONAL", notional: "5" }
  ]
};

test("accepts only active USDT-margined perpetual contracts with complete filters", () => {
  const result = normalizeUsdtPerpetualFilters({ symbols: [valid] }, ["BTCUSDT"]);
  assert.deepEqual(result.BTCUSDT, {
    tickSize: 0.1, stepSize: 0.001, minQty: 0.001, maxQty: 100, minNotional: 5
  });
});

test("rejects delivery, non-trading and non-USDT-margined contracts", () => {
  const rows = [
    valid,
    { ...valid, symbol: "ETHUSDT", contractType: "CURRENT_QUARTER" },
    { ...valid, symbol: "SOLUSDT", status: "PENDING_TRADING" },
    { ...valid, symbol: "BNBUSDT", marginAsset: "BNB" },
    { ...valid, symbol: "XRPUSDT", quoteAsset: "USDC" }
  ];
  const result = normalizeUsdtPerpetualFilters({ symbols: rows },
    ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT"]);
  assert.deepEqual(Object.keys(result), ["BTCUSDT"]);
});

test("rejects incomplete, coercible and inconsistent exchange filters", () => {
  const invalidRows = [
    { ...valid, symbol: "ETHUSDT", filters: valid.filters.filter((f) => f.filterType !== "PRICE_FILTER") },
    { ...valid, symbol: "SOLUSDT", filters: valid.filters.map((f) =>
      f.filterType === "MARKET_LOT_SIZE" ? { ...f, stepSize: "" } : f) },
    { ...valid, symbol: "BNBUSDT", filters: valid.filters.map((f) =>
      f.filterType === "MARKET_LOT_SIZE" ? { ...f, minQty: true } : f) },
    { ...valid, symbol: "XRPUSDT", filters: valid.filters.map((f) =>
      f.filterType === "MARKET_LOT_SIZE" ? { ...f, maxQty: "0.0001" } : f) }
  ];
  const result = normalizeUsdtPerpetualFilters({ symbols: invalidRows },
    ["ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT"]);
  assert.deepEqual(result, {});
});
