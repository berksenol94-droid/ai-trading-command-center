import test from "node:test";
import assert from "node:assert/strict";
import { normalizeSpotQuantity, parseSpotSymbolFilters } from "./spotFilters.js";

const info = (filters, extra = {}) => ({
  symbol: "BTCUSDT",
  status: "TRADING",
  isSpotTradingAllowed: true,
  filters,
  ...extra
});

test("parses Binance LOT_SIZE and MIN_NOTIONAL filters", () => {
  const parsed = parseSpotSymbolFilters(info([
    { filterType: "LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "100" },
    { filterType: "MIN_NOTIONAL", minNotional: "5" }
  ]));
  assert.deepEqual(parsed, {
    stepSize: 0.001,
    minQty: 0.001,
    maxQty: 100,
    minNotional: 5,
    source: "BINANCE_SPOT_EXCHANGE_INFO"
  });
});

test("prefers MARKET_LOT_SIZE when available", () => {
  const parsed = parseSpotSymbolFilters(info([
    { filterType: "LOT_SIZE", stepSize: "0.01", minQty: "0.01", maxQty: "100" },
    { filterType: "MARKET_LOT_SIZE", stepSize: "0.1", minQty: "0.1", maxQty: "10" },
    { filterType: "NOTIONAL", minNotional: "10" }
  ]));
  assert.equal(parsed.stepSize, 0.1);
  assert.equal(parsed.minNotional, 10);
});

test("rounds quantity down to step size without exceeding requested amount", () => {
  const result = normalizeSpotQuantity(0.123456, 100, {
    stepSize: 0.001, minQty: 0.001, maxQty: 100, minNotional: 5
  });
  assert.equal(result.valid, true);
  assert.equal(result.quantity, 0.123);
  assert.ok(result.quantity <= 0.123456);
});

test("rejects below-minimum notional, out-of-range and missing filters", () => {
  const filters = { stepSize: 0.01, minQty: 0.01, maxQty: 10, minNotional: 5 };
  assert.equal(normalizeSpotQuantity(0.02, 100, filters).reason, "BELOW_MIN_NOTIONAL");
  assert.equal(normalizeSpotQuantity(11, 100, filters).reason, "QUANTITY_OUT_OF_BOUNDS");
  assert.equal(normalizeSpotQuantity(1, 100, null).reason, "MISSING_OR_INVALID_EXCHANGE_FILTERS");
});

test("does not parse disabled or incomplete Spot symbols", () => {
  assert.equal(parseSpotSymbolFilters(info([], { status: "BREAK" })), null);
  assert.equal(parseSpotSymbolFilters(info([{ filterType: "LOT_SIZE", stepSize: "0", minQty: "0", maxQty: "0" }])), null);
  assert.equal(parseSpotSymbolFilters(info([{ filterType: "LOT_SIZE", stepSize: "0.01", minQty: "0.01", maxQty: "10" }])), null);
});
