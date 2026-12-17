import test from "node:test";
import assert from "node:assert/strict";
import { evaluateMarket } from "./scanner.js";

function frame(direction = 1) {
  return {
    price: 100,
    ema20: direction === 1 ? 101 : 99,
    ema50: 100,
    rsi14: direction === 1 ? 58 : 42,
    atr14: 1,
    macd: direction,
    vwap24: direction === 1 ? 99 : 101
  };
}
function market(direction = 1) {
  return {
    symbol: "BTCUSDT",
    timeframes: {
      "5m": frame(direction),
      "15m": frame(direction),
      "1h": frame(direction),
      "4h": frame(direction)
    }
  };
}

test("incomplete data fails closed to WAIT", () => {
  const result = evaluateMarket({ symbol: "BTCUSDT", timeframes: { "5m": frame() } });
  assert.equal(result.decision, "WAIT");
  assert.equal(result.status, "DATA_INCOMPLETE");
  assert.equal(result.tradePlan, null);
});

test("null options use the default score threshold", () => {
  const result = evaluateMarket(market(1), null);
  assert.equal(result.decision, "LONG");
  assert.ok(result.score >= 65);
});

test("aligned bullish structure can create a LONG paper candidate", () => {
  const result = evaluateMarket(market(1));
  assert.equal(result.decision, "LONG");
  assert.ok(result.score >= 65);
  assert.ok(result.tradePlan.stop < result.tradePlan.entry);
  assert.ok(result.tradePlan.target2 > result.tradePlan.entry);
});

test("aligned bearish structure waits in the spot long-only scanner", () => {
  const result = evaluateMarket(market(-1));
  assert.equal(result.decision, "WAIT");
  assert.equal(result.tradePlan, null);
});

test("SHORT analysis is available only when explicitly enabled for research", () => {
  const result = evaluateMarket(market(-1), { allowShort: true });
  assert.equal(result.decision, "SHORT");
  assert.ok(result.tradePlan.stop > result.tradePlan.entry);
  assert.ok(result.tradePlan.target2 < result.tradePlan.entry);
});

test("conflicting higher timeframe direction must wait", () => {
  const input = market(1);
  input.timeframes["4h"] = frame(-1);
  const result = evaluateMarket(input);
  assert.equal(result.decision, "WAIT");
  assert.equal(result.tradePlan, null);
});

test("invalid numeric values fail closed", () => {
  const input = market(1);
  input.timeframes["5m"].atr14 = Number.NaN;
  const result = evaluateMarket(input);
  assert.equal(result.decision, "WAIT");
  assert.equal(result.status, "DATA_INCOMPLETE");
});

test("bearish RSI in bullish range does not add bullish points", () => {
  const input = market(-1);
  input.timeframes["5m"].rsi14 = 58;
  input.timeframes["15m"].rsi14 = 58;
  const result = evaluateMarket(input);
  assert.equal(result.decision, "WAIT");
  assert.equal(result.score, -91);
});


test("WIFUSDT uses the same validated multi-timeframe paper scanner", () => {
  const input = market(1);
  input.symbol = "WIFUSDT";
  const result = evaluateMarket(input);
  assert.equal(result.symbol, "WIFUSDT");
  assert.equal(result.decision, "LONG");
  assert.equal(result.status, "EXPERIMENTAL_PAPER_SIGNAL");
});
