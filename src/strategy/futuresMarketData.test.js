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
    { filterType: "PRICE_FILTER", minPrice: "0.10", maxPrice: "1000000", tickSize: "0.10" },
    { filterType: "MARKET_LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "100" },
    { filterType: "MIN_NOTIONAL", notional: "5" }
  ]
};

test("accepts only active USDT-margined perpetual contracts with complete filters", () => {
  const result = normalizeUsdtPerpetualFilters({ symbols: [valid] }, ["BTCUSDT"]);
  assert.deepEqual(result.BTCUSDT, {
    minPrice: 0.1, maxPrice: 1000000, tickSize: 0.1,
    stepSize: 0.001, minQty: 0.001, maxQty: 100,
    minNotional: 5, maxNotional: null
  });
});

test("normalizes the optional maximum notional from the NOTIONAL filter", () => {
  const row = {
    ...valid,
    filters: [
      valid.filters[0],
      valid.filters[1],
      { filterType: "NOTIONAL", minNotional: "5", maxNotional: "250000" }
    ]
  };
  const result = normalizeUsdtPerpetualFilters({ symbols: [row] }, ["BTCUSDT"]);
  assert.equal(result.BTCUSDT.maxNotional, 250000);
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
      f.filterType === "MARKET_LOT_SIZE" ? { ...f, maxQty: "0.0001" } : f) },
    { ...valid, symbol: "DOGEUSDT", filters: valid.filters.map((f) =>
      f.filterType === "PRICE_FILTER" ? { ...f, maxPrice: "0.01" } : f) },
    { ...valid, symbol: "LINKUSDT", filters: [
      valid.filters[0], valid.filters[1],
      { filterType: "NOTIONAL", minNotional: "5", maxNotional: "4" }
    ] }
  ];
  const result = normalizeUsdtPerpetualFilters({ symbols: invalidRows },
    ["ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT", "ADAUSDT", "DOGEUSDT", "LINKUSDT"]);
  assert.deepEqual(Object.keys(result), []);
});

test("accepts zero PRICE_FILTER values as disabled Binance rules", () => {
  const disabled = {
    ...valid,
    filters: valid.filters.map((filter) => filter.filterType === "PRICE_FILTER"
      ? { ...filter, minPrice: "0", maxPrice: "0", tickSize: "0" }
      : filter)
  };
  const result = normalizeUsdtPerpetualFilters({ symbols: [disabled] }, ["BTCUSDT"]);
  assert.equal(result.BTCUSDT.minPrice, 0);
  assert.equal(result.BTCUSDT.maxPrice, 0);
  assert.equal(result.BTCUSDT.tickSize, 0);
});
