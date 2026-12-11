import test from "node:test";
import assert from "node:assert/strict";
import {
  DERIVATIVE_PERIOD_MS,
  getDerivativesContextAt,
  evaluateMarketWithDerivatives
} from "./derivativesIntelligence.js";

function history({
  oiValues = [100, 100, 100, 100, 100, 100, 101],
  longShort = 1,
  funding = 0,
  taker = 1.1,
  now = 20 * 60 * 60 * 1000
} = {}) {
  const start = now - 12 * 60 * 60 * 1000;
  const openInterest = oiValues.map((value, index) => ({
    timestamp: start + index * 2 * 60 * 60 * 1000,
    sumOpenInterestValue: String(value)
  }));
  const takerFlow = Array.from({ length: 7 }, (_, index) => ({
    timestamp: start + index * 2 * 60 * 60 * 1000,
    availableAt: start + (index + 1) * 2 * 60 * 60 * 1000,
    buySellRatio: String(taker + index * 0.01),
    buyVol: "100",
    sellVol: String(100 / taker)
  }));
  const globalLongShort = Array.from({ length: 7 }, (_, index) => ({
    timestamp: start + (index + 1) * 2 * 60 * 60 * 1000,
    longShortRatio: String(longShort),
    longAccount: String(longShort / (1 + longShort)),
    shortAccount: String(1 / (1 + longShort))
  }));
  const fundingRows = [
    { fundingTime: start + 4 * 60 * 60 * 1000, fundingRate: String(funding) },
    { fundingTime: start + 12 * 60 * 60 * 1000, fundingRate: String(funding) }
  ];
  return { openInterest, takerFlow, globalLongShort, funding: fundingRows };
}

function market(direction = "LONG") {
  const bullish = direction === "LONG";
  const frame = {
    price: 100,
    ema20: bullish ? 102 : 98,
    ema50: bullish ? 100 : 100,
    rsi14: bullish ? 58 : 42,
    atr14: 1,
    macd: bullish ? 1 : -1,
    vwap24: bullish ? 99 : 101
  };
  return {
    symbol: "BTCUSDT",
    price: 100,
    timeframes: { "5m": frame, "15m": frame, "1h": frame, "4h": frame }
  };
}

test("derivatives context uses only records available at the decision time", () => {
  const now = 20 * 60 * 60 * 1000;
  const data = history({ now, taker: 1.1 });
  const context = getDerivativesContextAt(data, now);
  assert.equal(context.available, true);
  assert.ok(context.timestamps.taker <= now);
  assert.ok(context.timestamps.openInterest <= now);
  assert.ok(context.timestamps.globalLongShort <= now);
  assert.ok(context.timestamps.funding <= now);
  assert.ok(context.oiChangePct6h > 0);
});

test("future records are not used before their publication/completion time", () => {
  const now = 20 * 60 * 60 * 1000;
  const data = history({ now, taker: 1.2 });
  const beforePeriodEnd = getDerivativesContextAt(data, now - 90 * 60 * 1000);
  assert.equal(beforePeriodEnd.available, true);
  assert.ok(beforePeriodEnd.timestamps.taker <= now - 90 * 60 * 1000);
  assert.ok(beforePeriodEnd.timestamps.globalLongShort <= now - 90 * 60 * 1000);
  assert.equal(beforePeriodEnd.takerBuySellRatio, 1.24);
});

test("stale or missing derivatives data fails closed", () => {
  const data = history();
  const missing = getDerivativesContextAt({}, 20 * 60 * 60 * 1000);
  assert.equal(missing.available, false);
  const stale = getDerivativesContextAt(data, 20 * 60 * 60 * 1000 + 10 * 60 * 60 * 1000);
  assert.equal(stale.available, false);
});

test("technical LONG is vetoed when long crowding and selling pressure indicate squeeze risk", () => {
  const now = 20 * 60 * 60 * 1000;
  const data = history({
    now,
    oiValues: [100, 100, 100, 100, 100, 100, 102],
    longShort: 1.2,
    funding: 0.0002,
    taker: 0.88
  });
  const context = getDerivativesContextAt(data, now);
  const signal = evaluateMarketWithDerivatives(market("LONG"), context);
  assert.equal(signal.decision, "WAIT");
  assert.equal(signal.status, "DERIVATIVES_FILTERED");
});

test("technical SHORT is vetoed when short crowding and buying pressure indicate squeeze risk", () => {
  const now = 20 * 60 * 60 * 1000;
  const data = history({
    now,
    oiValues: [100, 100, 100, 100, 100, 100, 102],
    longShort: 0.8,
    funding: -0.0002,
    taker: 1.15
  });
  const context = getDerivativesContextAt(data, now);
  const signal = evaluateMarketWithDerivatives(market("SHORT"), context);
  assert.equal(signal.decision, "WAIT");
  assert.equal(signal.status, "DERIVATIVES_FILTERED");
});

test("aligned technical and taker-flow evidence can confirm a non-crowded direction", () => {
  const now = 20 * 60 * 60 * 1000;
  const longContext = getDerivativesContextAt(history({ now, longShort: 1, funding: 0, taker: 1.12 }), now);
  const shortContext = getDerivativesContextAt(history({ now, longShort: 1, funding: 0, taker: 0.88 }), now);
  const longSignal = evaluateMarketWithDerivatives(market("LONG"), longContext);
  const shortSignal = evaluateMarketWithDerivatives(market("SHORT"), shortContext);
  assert.equal(longSignal.decision, "LONG");
  assert.equal(longSignal.status, "DERIVATIVES_CONFIRMED_PAPER_SIGNAL");
  assert.equal(shortSignal.decision, "SHORT");
  assert.equal(shortSignal.status, "DERIVATIVES_CONFIRMED_PAPER_SIGNAL");
});

test("a crowded side without open-interest build-up is not falsely labelled as squeeze crowding", () => {
  const now = 20 * 60 * 60 * 1000;
  const data = history({
    now,
    oiValues: [100, 100, 100, 100, 100, 100, 100],
    longShort: 1.25,
    funding: 0.0003,
    taker: 1.1
  });
  const signal = evaluateMarketWithDerivatives(market("LONG"), getDerivativesContextAt(data, now));
  assert.equal(signal.decision, "LONG");
});
