import test from "node:test";
import assert from "node:assert/strict";
import {
  FUTURES_PAPER_DEFAULTS,
  createFuturesPaperState,
  estimateFuturesLiquidationPrice,
  getFuturesPaperMetrics,
  openFuturesPaperPosition,
  closeFuturesPaperPosition,
  closeFuturesPaperPositionFromMarket,
  processFuturesPaperSnapshot
} from "./futuresPaperTrading.js";

const NOW = Date.parse("2026-12-17T20:00:00.000Z");
const filters = {
  minPrice: 0.01, maxPrice: 1_000_000, tickSize: 0.01,
  stepSize: 0.001, minQty: 0.001, maxQty: 1000, minNotional: 5
};
function market(symbol = "BTCUSDT", price = 100) {
  return {
    symbol,
    markPrice: price,
    settlementMarkPrice: price,
    markPriceObservedAt: NOW,
    book: { bestBid: price - 0.1, bestAsk: price + 0.1, observedAt: NOW },
    exchangeFilters: filters,
    fundingRate: 0,
    fundingTime: 0
  };
}
function signal(side = "LONG") {
  return {
    symbol: "BTCUSDT",
    decision: side,
    tradePlan: side === "LONG"
      ? { stop: 98, target1: 104, target2: 108 }
      : { stop: 102, target1: 96, target2: 92 }
  };
}


test("rejects paper entries outside PRICE_FILTER bounds and above NOTIONAL max", () => {
  const state = createFuturesPaperState();
  const belowMin = market("BTCUSDT", 100);
  belowMin.exchangeFilters = { ...filters, minPrice: 1000 };
  assert.equal(openFuturesPaperPosition(state, belowMin, signal("LONG"), NOW).positions.length, 0);

  const aboveMax = market("BTCUSDT", 100);
  aboveMax.exchangeFilters = { ...filters, maxPrice: 100 };
  aboveMax.book.bestAsk = 101;
  assert.equal(openFuturesPaperPosition(state, aboveMax, signal("LONG"), NOW).positions.length, 0);

  const maxNotional = market("BTCUSDT", 100);
  maxNotional.exchangeFilters = { ...filters, maxNotional: 10 };
  assert.equal(openFuturesPaperPosition(state, maxNotional, signal("LONG"), NOW).positions.length, 0);
});

test("market entries accept disabled PRICE_FILTER bounds and align quantity from minQty", () => {
  const state = createFuturesPaperState({ startingBalance: 100 });
  const snapshot = market();
  snapshot.exchangeFilters = {
    ...filters,
    minPrice: 0,
    maxPrice: 0,
    tickSize: 0,
    minQty: 0.002,
    stepSize: 0.003
  };
  const opened = openFuturesPaperPosition(state, snapshot, signal("LONG"), NOW);
  assert.equal(opened.positions.length, 1);
  const quantity = opened.positions[0].remainingQty;
  assert.ok(quantity >= 0.002);
  const stepUnits = (quantity - 0.002) / 0.003;
  assert.ok(Math.abs(stepUnits - Math.round(stepUnits)) < 1e-8);
});

test("fresh Mark Price still triggers isolated liquidation when order-book data is stale or absent", () => {
  const opened = openFuturesPaperPosition(createFuturesPaperState(), market(), signal("LONG"), NOW);
  assert.equal(opened.positions.length, 1);

  const markOnly = {
    symbol: "BTCUSDT",
    markPrice: 70,
    markPriceObservedAt: NOW + 1
  };
  const liquidated = processFuturesPaperSnapshot(opened, [markOnly], [], NOW + 1);

  assert.equal(liquidated.positions.length, 0);
  assert.equal(liquidated.trades[0].status, "CLOSED");
  assert.equal(liquidated.trades[0].exitReason, "LIQUIDATION");
  assert.equal(liquidated.trades[0].liquidationMarkPrice, 70);
});

test("manual market close rejects stale, future-dated and mismatched market snapshots", () => {
  const opened = openFuturesPaperPosition(createFuturesPaperState(), market(), signal("LONG"), NOW);
  const positionId = opened.positions[0].id;
  const stale = { ...market("BTCUSDT", 101), markPriceObservedAt: NOW - 120_000,
    book: { bestBid: 100.9, bestAsk: 101.1, observedAt: NOW } };
  assert.equal(closeFuturesPaperPositionFromMarket(opened, positionId, stale, NOW).positions.length, 1);
  const future = { ...market("BTCUSDT", 101), markPriceObservedAt: NOW + 1,
    book: { bestBid: 100.9, bestAsk: 101.1, observedAt: NOW } };
  assert.equal(closeFuturesPaperPositionFromMarket(opened, positionId, future, NOW).positions.length, 1);
  const wrongSymbol = { ...market("ETHUSDT", 101),
    book: { bestBid: 100.9, bestAsk: 101.1, observedAt: NOW } };
  assert.equal(closeFuturesPaperPositionFromMarket(opened, positionId, wrongSymbol, NOW).positions.length, 1);
  const fresh = { ...market("BTCUSDT", 101),
    book: { bestBid: 100.9, bestAsk: 101.1, observedAt: NOW } };
  const closed = closeFuturesPaperPositionFromMarket(opened, positionId, fresh, NOW);
  assert.equal(closed.positions.length, 0);
  assert.equal(closed.trades[0].exitReason, "MANUAL");
});

test("restored paper state cannot bypass the hard 5x leverage cap at entry", () => {
  const restored = createFuturesPaperState({ startingBalance: 100 });
  restored.settings.leverage = 25;
  restored.settings.maxLeverage = 50;
  const opened = openFuturesPaperPosition(restored, market(), signal("LONG"), NOW);
  assert.equal(opened.positions.length, 1);
  assert.equal(opened.positions[0].leverage, 5);
  assert.equal(opened.settings.leverage, 5);
  assert.equal(opened.settings.maxLeverage, 5);
  assert.ok(opened.positions[0].initialMargin >=
    opened.positions[0].entryPrice * opened.positions[0].remainingQty / 5);
});

test("Futures paper defaults are isolated margin and 5x, never live execution", () => {
  const state = createFuturesPaperState();
  assert.equal(FUTURES_PAPER_DEFAULTS.leverage, 5);
  assert.equal(state.mode, "PAPER_ONLY");
  assert.equal(state.marginMode, "ISOLATED");
  assert.equal(state.settings.leverage, 5);
  assert.equal(state.enabled, false);
});

test("opens a virtual LONG with reserved isolated margin and a liquidation estimate", () => {
  const state = createFuturesPaperState({ startingBalance: 100 });
  const opened = openFuturesPaperPosition(state, market(), signal("LONG"), NOW);
  assert.equal(opened.positions.length, 1);
  const p = opened.positions[0];
  assert.equal(p.side, "LONG");
  assert.equal(p.leverage, 5);
  assert.ok(p.isolatedWallet > 0);
  assert.ok(p.liquidationPrice < p.entryPrice);
  assert.equal(p.liquidationEstimateType, "FIXED_MMR_APPROXIMATION");
  assert.equal(p.maintenanceMarginRateUsed, FUTURES_PAPER_DEFAULTS.maintenanceMarginRate);
  assert.equal(opened.trades[0].liquidationEstimateType, "FIXED_MMR_APPROXIMATION");
  assert.ok(opened.freeBalance < 100);
  const expectedEquity = 100 - p.entryFee + (p.markPrice - p.entryPrice) * p.remainingQty;
  assert.ok(Math.abs(getFuturesPaperMetrics(opened).equity - expectedEquity) < 0.02);
});

test("opens a virtual SHORT and places liquidation above entry", () => {
  const state = createFuturesPaperState({ startingBalance: 100 });
  const opened = openFuturesPaperPosition(state, market(), signal("SHORT"), NOW);
  assert.equal(opened.positions.length, 1);
  assert.equal(opened.positions[0].side, "SHORT");
  assert.ok(opened.positions[0].liquidationPrice > opened.positions[0].entryPrice);
  assert.equal(opened.positions[0].liquidationEstimateType, "FIXED_MMR_APPROXIMATION");
  assert.equal(opened.trades[0].maintenanceMarginRateUsed, FUTURES_PAPER_DEFAULTS.maintenanceMarginRate);
});

test("fallback liquidation estimate rejects invalid sides and coercible non-numeric fields", () => {
  const base = { remainingQty: 1, entryPrice: 100, isolatedWallet: 20, side: "LONG" };
  for (const invalidPosition of [
    { ...base, side: "BOTH" },
    { ...base, side: "BUY" },
    { ...base, remainingQty: true },
    { ...base, entryPrice: false },
    { ...base, isolatedWallet: null }
  ]) {
    assert.equal(estimateFuturesLiquidationPrice(invalidPosition), null);
  }
  assert.equal(estimateFuturesLiquidationPrice(base, true), null);
  assert.equal(estimateFuturesLiquidationPrice(base, null), null);
  assert.ok(estimateFuturesLiquidationPrice({ ...base, side: "SHORT" }) > 100);
});

test("leverage is clamped to a maximum of 5x", () => {
  const state = createFuturesPaperState({ leverage: 25, maxLeverage: 20 });
  assert.equal(state.settings.leverage, 5);
  assert.equal(state.settings.maxLeverage, 5);
});

test("rejects stale mark prices independently of a fresh order book", () => {
  const state = createFuturesPaperState();
  const staleMark = market();
  staleMark.markPriceObservedAt = NOW - 120_000;
  assert.equal(openFuturesPaperPosition(state, staleMark, signal(), NOW).positions.length, 0);
});

test("rejects a Futures signal whose symbol does not match the market snapshot", () => {
  const state = createFuturesPaperState();
  const mismatchedSignal = { ...signal("LONG"), symbol: "ETHUSDT" };
  assert.equal(openFuturesPaperPosition(state, market("BTCUSDT"), mismatchedSignal, NOW).positions.length, 0);
});

test("rejects stale books, invalid filters and unsafe stop geometry", () => {
  const state = createFuturesPaperState();
  const stale = market();
  stale.book.observedAt = NOW - 120_000;
  assert.equal(openFuturesPaperPosition(state, stale, signal(), NOW).positions.length, 0);
  const noFilters = market();
  noFilters.exchangeFilters = null;
  assert.equal(openFuturesPaperPosition(state, noFilters, signal(), NOW).positions.length, 0);
  assert.equal(openFuturesPaperPosition(state, market(), {
    ...signal("LONG"), tradePlan: { stop: 101, target1: 104, target2: 108 }
  }, NOW).positions.length, 0);
});

test("paper snapshot can open both directions only while manually enabled", () => {
  const disabled = createFuturesPaperState();
  assert.equal(processFuturesPaperSnapshot(disabled, [market()], [signal("LONG")], NOW).positions.length, 0);
  const enabled = createFuturesPaperState();
  enabled.enabled = true;
  const opened = processFuturesPaperSnapshot(enabled, [market()], [signal("SHORT")], NOW);
  assert.equal(opened.positions.length, 1);
  assert.equal(opened.positions[0].side, "SHORT");
});

test("liquidation executes from the observed mark price and caps isolated loss at allocated collateral", () => {
  const state = createFuturesPaperState({ startingBalance: 100 });
  const opened = openFuturesPaperPosition(state, market(), signal("LONG"), NOW);
  const position = opened.positions[0];
  const maxAllocatedLoss = position.initialMargin + position.entryFee;
  const stressed = { ...market("BTCUSDT", 60), book: { bestBid: 59.9, bestAsk: 60.1, observedAt: NOW + 1_000 } };
  const closed = processFuturesPaperSnapshot(opened, [stressed], [], NOW + 1_000);
  assert.equal(closed.positions.length, 0);
  assert.equal(closed.trades[0].exitReason, "LIQUIDATION");
  assert.equal(closed.trades[0].liquidationMarkPrice, 60);
  assert.ok(closed.trades[0].exitPrice < 60);
  assert.ok(closed.trades[0].netPnl >= -maxAllocatedLoss - 1e-6);
  assert.ok(closed.freeBalance >= 100 - maxAllocatedLoss - 1e-6);
});

test("does not substitute the current mark price for a missing funding settlement mark", () => {
  const opened = openFuturesPaperPosition(
    createFuturesPaperState({ startingBalance: 100 }),
    market("BTCUSDT", 100),
    signal("LONG"),
    NOW
  );
  const settlementTime = NOW + 10_000;
  const snapshot = {
    ...market("BTCUSDT", 105),
    book: { bestBid: 104.9, bestAsk: 105.1, observedAt: settlementTime },
    markPriceObservedAt: settlementTime,
    fundingRate: 0.001,
    fundingTime: settlementTime
  };
  delete snapshot.settlementMarkPrice;
  const next = processFuturesPaperSnapshot(opened, [snapshot], [], settlementTime);
  assert.equal(next.events.filter((event) => event.type === "FUNDING").length, 0);
  assert.equal(next.positions[0].lastFundingTime, 0);
  assert.equal(next.positions[0].markPrice, 105);
});

test("rejects boolean and blank market prices before opening a paper position", () => {
  for (const badPrice of [true, false, null, "", "   "]) {
    const snapshot = {
      ...market("BTCUSDT", 100),
      markPrice: badPrice
    };
    assert.equal(
      openFuturesPaperPosition(createFuturesPaperState(), snapshot, signal("LONG"), NOW).positions.length,
      0
    );
  }
});

test("funding debits LONG free wallet first and credits SHORT free wallet", () => {
  const long = openFuturesPaperPosition(createFuturesPaperState(), market(), signal("LONG"), NOW);
  const short = openFuturesPaperPosition(createFuturesPaperState(), market(), signal("SHORT"), NOW);
  const fundingTime = NOW + 10_000;
  const longNext = processFuturesPaperSnapshot(long, [{
    ...market("BTCUSDT", 100),
    book: { bestBid: 99.9, bestAsk: 100.1, observedAt: fundingTime },
    fundingRate: 0.001,
    fundingTime
  }], [], fundingTime);
  const shortNext = processFuturesPaperSnapshot(short, [{
    ...market("BTCUSDT", 100),
    book: { bestBid: 99.9, bestAsk: 100.1, observedAt: fundingTime },
    fundingRate: 0.001,
    fundingTime
  }], [], fundingTime);
  assert.equal(longNext.positions[0].isolatedWallet, long.positions[0].isolatedWallet);
  assert.ok(longNext.freeBalance < long.freeBalance);
  assert.equal(shortNext.positions[0].isolatedWallet, short.positions[0].isolatedWallet);
  assert.ok(shortNext.freeBalance > short.freeBalance);
});

test("funding debit spills into isolated collateral only after free wallet is exhausted", () => {
  const opened = openFuturesPaperPosition(createFuturesPaperState(), market(), signal("LONG"), NOW);
  opened.freeBalance = 0;
  const beforeMargin = opened.positions[0].isolatedWallet;
  const fundingTime = NOW + 10_000;
  const settled = processFuturesPaperSnapshot(opened, [{
    ...market("BTCUSDT", 100),
    book: { bestBid: 99.9, bestAsk: 100.1, observedAt: fundingTime },
    fundingRate: 0.0001,
    fundingTime
  }], [], fundingTime);
  assert.equal(settled.freeBalance, 0);
  assert.ok(settled.positions.length === 1);
  assert.ok(settled.positions[0].isolatedWallet < beforeMargin);
  const fundingEvent = settled.events.find((event) => event.type === "FUNDING");
  assert.ok(fundingEvent);
  assert.ok(fundingEvent.walletDelta === 0);
  assert.ok(fundingEvent.isolatedMarginDelta < 0);
});

test("TP1 releases only the proportional remaining isolated wallet after funding debits", () => {
  const opened = openFuturesPaperPosition(createFuturesPaperState(), market(), signal("LONG"), NOW);
  opened.freeBalance = 0;
  const fundingTime = NOW + 10_000;
  const partialTime = NOW + 300_001;
  const funded = processFuturesPaperSnapshot(opened, [{
    ...market("BTCUSDT", 104.5),
    markPriceObservedAt: partialTime,
    book: { bestBid: 104.4, bestAsk: 104.6, observedAt: partialTime },
    fundingHistory: [{ fundingTime, fundingRate: 0.0001, markPrice: 100 }],
    lastClosedCandle: {
      open: 100, high: 105, low: 100, close: 104.5,
      closeTime: NOW + 300_000
    }
  }], [], partialTime);
  assert.equal(funded.positions.length, 1);
  const position = funded.positions[0];
  assert.equal(position.target1Done, true);
  const fundingEvent = funded.events.find((event) => event.type === "FUNDING");
  assert.ok(fundingEvent.isolatedMarginDelta < 0);
  const expectedReleasedCollateral = opened.positions[0].isolatedWallet +
    fundingEvent.isolatedMarginDelta;
  const expectedHalfCollateral = expectedReleasedCollateral / 2;
  const partialExit = funded.events.find((event) => event.type === "PARTIAL_EXIT");
  assert.ok(partialExit);
  assert.ok(Math.abs(
    funded.freeBalance - (expectedHalfCollateral +
      (funded.trades[0].partialExit.pnl))
  ) < 1e-5);
  assert.ok(Math.abs(position.isolatedWallet - expectedHalfCollateral) < 1e-8);
  assert.ok(position.isolatedWallet < position.initialMargin);
});

test("closed trade net PnL reconciles wallet-funded funding exactly once", () => {
  const opened = openFuturesPaperPosition(createFuturesPaperState({ startingBalance: 100 }), market(), signal("LONG"), NOW);
  const fundingTime = NOW + 10_000;
  const funded = processFuturesPaperSnapshot(opened, [{
    ...market("BTCUSDT", 100),
    book: { bestBid: 99.9, bestAsk: 100.1, observedAt: fundingTime },
    fundingRate: 0.001,
    fundingTime
  }], [], fundingTime);
  const closed = closeFuturesPaperPosition(funded, funded.positions[0].id, 100, "MANUAL", fundingTime + 1);
  assert.equal(closed.positions.length, 0);
  assert.ok(Math.abs((closed.freeBalance - 100) - closed.trades[0].netPnl) < 1e-6);
});

test("liquidation estimate returns null for invalid position inputs", () => {
  assert.equal(estimateFuturesLiquidationPrice(null), null);
  assert.equal(estimateFuturesLiquidationPrice({ side: "LONG", remainingQty: 0, entryPrice: 100, isolatedWallet: 10 }), null);
});

test("partial take-profit books its PnL exactly once and moves stop to entry", () => {
  const opened = openFuturesPaperPosition(createFuturesPaperState(), market(), signal("LONG"), NOW);
  const before = opened.positions[0];
  const candleMarket = {
    ...market("BTCUSDT", 104.5),
    markPriceObservedAt: NOW + 300_001,
    book: { bestBid: 104.4, bestAsk: 104.6, observedAt: NOW + 300_001 },
    lastClosedCandle: { open: 100, high: 105, low: 100, close: 104.5, closeTime: NOW + 300_000 }
  };
  const next = processFuturesPaperSnapshot(opened, [candleMarket], [], NOW + 300_001);
  assert.equal(next.positions.length, 1);
  const after = next.positions[0];
  const expectedPartialQty = before.remainingQty / 2;
  assert.ok(after.target1Done);
  assert.equal(after.remainingQty, expectedPartialQty);
  assert.equal(after.stop, after.entryPrice);
  assert.ok(Math.abs(after.realizedPartialPnl - next.trades[0].partialExit.pnl) < 1e-5);
  assert.ok(after.realizedPartialPnl > 0);
});

test("does not replay the same closed candle after TP1 moves the stop", () => {
  const opened = openFuturesPaperPosition(createFuturesPaperState(), market(), signal("LONG"), NOW);
  const candleMarket = {
    ...market("BTCUSDT", 104.5),
    markPriceObservedAt: NOW + 300_001,
    book: { bestBid: 104.4, bestAsk: 104.6, observedAt: NOW + 300_001 },
    lastClosedCandle: { open: 100, high: 105, low: 100, close: 104.5, closeTime: NOW + 300_000 }
  };
  const afterTarget = processFuturesPaperSnapshot(opened, [candleMarket], [], NOW + 300_001);
  assert.equal(afterTarget.positions[0].target1Done, true);
  const repeatedCandle = {
    ...candleMarket,
    book: { ...candleMarket.book, observedAt: NOW + 300_002 },
    lastClosedCandle: { ...candleMarket.lastClosedCandle, low: 99 }
  };
  const repeated = processFuturesPaperSnapshot(afterTarget, [repeatedCandle], [], NOW + 300_002);
  assert.equal(repeated.positions.length, 1);
  assert.equal(repeated.positions[0].target1Done, true);
});

test("does not reopen after an automated position closes on the same signal candle", () => {
  const state = createFuturesPaperState();
  state.enabled = true;
  const signalCandleCloseTime = NOW - 1_000;
  const initialMarket = {
    ...market(),
    lastClosedCandle: { open: 100, high: 100.5, low: 99.5, close: 100, closeTime: signalCandleCloseTime }
  };
  const automatedSignal = { ...signal("LONG"), signalCandleCloseTime };
  const opened = processFuturesPaperSnapshot(state, [initialMarket], [automatedSignal], NOW);
  assert.equal(opened.positions.length, 1);
  const exitTime = NOW + 300_000;
  const exitMarket = {
    ...market("BTCUSDT", 108),
    markPriceObservedAt: exitTime + 1,
    book: { bestBid: 107.9, bestAsk: 108.1, observedAt: exitTime + 1 },
    lastClosedCandle: { open: 100, high: 109, low: 100, close: 108, closeTime: exitTime }
  };
  const closed = processFuturesPaperSnapshot(opened, [exitMarket], [automatedSignal], exitTime + 1);
  assert.equal(closed.positions.length, 0);
  assert.equal(closed.trades[0].status, "CLOSED");
  assert.equal(closed.trades[0].exitReason, "TAKE_PROFIT_2");
});


test("SHORT funding credits and debits reconcile to closed-trade net PnL", () => {
  for (const fundingRate of [0.001, -0.001]) {
    const opened = openFuturesPaperPosition(
      createFuturesPaperState({ startingBalance: 100 }),
      market(),
      signal("SHORT"),
      NOW
    );
    const fundingTime = NOW + 10_000;
    const funded = processFuturesPaperSnapshot(opened, [{
      ...market("BTCUSDT", 100),
      book: { bestBid: 99.9, bestAsk: 100.1, observedAt: fundingTime },
      fundingRate,
      fundingTime
    }], [], fundingTime);
    assert.equal(funded.positions.length, 1);
    const closed = closeFuturesPaperPosition(
      funded,
      funded.positions[0].id,
      100,
      "MANUAL",
      fundingTime + 1
    );
    assert.equal(closed.positions.length, 0);
    assert.ok(
      Math.abs((closed.freeBalance - 100) - closed.trades[0].netPnl) < 1e-6,
      "SHORT fundingRate " + fundingRate + " must be included exactly once"
    );
  }
});

test("liquidates immediately after a funding debit breaches maintenance and skips later settlements", () => {
  const opened = openFuturesPaperPosition(
    createFuturesPaperState({ startingBalance: 100 }), market(), signal("LONG"), NOW
  );
  opened.freeBalance = 0;
  const firstFunding = NOW + 10_000;
  const secondFunding = NOW + 20_000;
  const settled = processFuturesPaperSnapshot([opened][0], [{
    ...market(),
    book: { bestBid: 99.9, bestAsk: 100.1, observedAt: secondFunding },
    fundingHistory: [
      { fundingTime: firstFunding, fundingRate: 0.3, markPrice: 100 },
      { fundingTime: secondFunding, fundingRate: -0.5, markPrice: 100 }
    ]
  }], [], secondFunding);
  assert.equal(settled.positions.length, 0);
  assert.equal(settled.trades[0].exitReason, "LIQUIDATION");
  const fundingEvents = settled.events.filter((event) => event.type === "FUNDING");
  assert.equal(fundingEvents.length, 1);
  assert.equal(fundingEvents[0].fundingTime, firstFunding);
  assert.equal(settled.events.filter((event) => event.type === "LIQUIDATION").length, 1);
});

test("processes every missed funding settlement once and in timestamp order", () => {
  const opened = openFuturesPaperPosition(
    createFuturesPaperState({ startingBalance: 100 }),
    market(),
    signal("LONG"),
    NOW
  );
  opened.freeBalance = 0;
  const firstFunding = NOW + 10_000;
  const secondFunding = NOW + 20_000;
  const history = [
    { fundingTime: secondFunding, fundingRate: 0.01, markPrice: 100 },
    { fundingTime: firstFunding, fundingRate: 0.01, markPrice: 100 }
  ];
  const settled = processFuturesPaperSnapshot(opened, [{
    ...market("BTCUSDT", 100),
    markPriceObservedAt: NOW + 30_000,
    book: { bestBid: 99.9, bestAsk: 100.1, observedAt: NOW + 30_000 },
    fundingHistory: history
  }], [], NOW + 30_000);
  const fundingEvents = settled.events.filter((event) => event.type === "FUNDING");
  assert.equal(fundingEvents.length, 2);
  assert.deepEqual(fundingEvents.map((event) => event.fundingTime).reverse(), [firstFunding, secondFunding]);
  assert.equal(settled.positions[0].lastFundingTime, secondFunding);
  assert.ok(settled.positions[0].isolatedWallet < opened.positions[0].isolatedWallet);

  const replayed = processFuturesPaperSnapshot(settled, [{
    ...market("BTCUSDT", 100),
    markPriceObservedAt: NOW + 40_000,
    book: { bestBid: 99.9, bestAsk: 100.1, observedAt: NOW + 40_000 },
    fundingHistory: history
  }], [], NOW + 40_000);
  assert.equal(replayed.events.filter((event) => event.type === "FUNDING").length, 2);
  assert.equal(replayed.positions[0].lastFundingTime, secondFunding);
});


test("LONG and SHORT partial exits reconcile total virtual wallet equity after final close", () => {
  for (const side of ["LONG", "SHORT"]) {
    const opened = openFuturesPaperPosition(
      createFuturesPaperState({ startingBalance: 100 }),
      market(),
      signal(side),
      NOW
    );
    assert.equal(opened.positions.length, 1);
    const partialTime = NOW + 300_001;
    const partialMarket = side === "LONG"
      ? {
          ...market("BTCUSDT", 104.5),
          markPriceObservedAt: partialTime,
          book: { bestBid: 104.4, bestAsk: 104.6, observedAt: partialTime },
          lastClosedCandle: { open: 100, high: 105, low: 99.5, close: 104.5, closeTime: partialTime - 1 }
        }
      : {
          ...market("BTCUSDT", 95.5),
          markPriceObservedAt: partialTime,
          book: { bestBid: 95.4, bestAsk: 95.6, observedAt: partialTime },
          lastClosedCandle: { open: 100, high: 100.5, low: 95, close: 95.5, closeTime: partialTime - 1 }
        };
    const afterPartial = processFuturesPaperSnapshot(opened, [partialMarket], [], partialTime);
    assert.equal(afterPartial.positions.length, 1, side + " should retain the runner after TP1");
    assert.equal(afterPartial.positions[0].target1Done, true);
    const closeTime = partialTime + 1;
    const finalPrice = side === "LONG" ? 106 : 94;
    const closed = closeFuturesPaperPosition(
      afterPartial,
      afterPartial.positions[0].id,
      finalPrice,
      "MANUAL",
      closeTime
    );
    assert.equal(closed.positions.length, 0);
    assert.ok(
      Math.abs((closed.freeBalance - 100) - closed.trades[0].netPnl) < 1e-5,
      side + " partial and final realized PnL must reconcile to the virtual wallet"
    );
  }
});


test("LONG and SHORT funding plus partial exits reconcile the full virtual wallet", () => {
  for (const side of ["LONG", "SHORT"]) {
    const opened = openFuturesPaperPosition(
      createFuturesPaperState({ startingBalance: 100 }),
      market(),
      signal(side),
      NOW
    );
    const fundingTime = NOW + 10_000;
    const funded = processFuturesPaperSnapshot(opened, [{
      ...market("BTCUSDT", 100),
      markPriceObservedAt: fundingTime,
      book: { bestBid: 99.9, bestAsk: 100.1, observedAt: fundingTime },
      fundingRate: 0.001,
      fundingTime
    }], [], fundingTime);
    assert.equal(funded.positions.length, 1, side + " remains open after funding");
    const partialTime = NOW + 300_001;
    const partialMarket = side === "LONG"
      ? {
          ...market("BTCUSDT", 104.5),
          markPriceObservedAt: partialTime,
          book: { bestBid: 104.4, bestAsk: 104.6, observedAt: partialTime },
          lastClosedCandle: { open: 100, high: 105, low: 99.5, close: 104.5, closeTime: partialTime - 1 }
        }
      : {
          ...market("BTCUSDT", 95.5),
          markPriceObservedAt: partialTime,
          book: { bestBid: 95.4, bestAsk: 95.6, observedAt: partialTime },
          lastClosedCandle: { open: 100, high: 100.5, low: 95, close: 95.5, closeTime: partialTime - 1 }
        };
    const partial = processFuturesPaperSnapshot(funded, [partialMarket], [], partialTime);
    assert.equal(partial.positions.length, 1, side + " retains its runner after TP1");
    assert.equal(partial.positions[0].target1Done, true);
    const closePrice = side === "LONG" ? 106 : 94;
    const closed = closeFuturesPaperPosition(
      partial,
      partial.positions[0].id,
      closePrice,
      "MANUAL",
      partialTime + 1
    );
    assert.equal(closed.positions.length, 0);
    assert.ok(
      Math.abs((closed.freeBalance - 100) - closed.trades[0].netPnl) < 1e-5,
      side + " funding, partial PnL, fees and final close must reconcile exactly once"
    );
    assert.ok(Math.abs(getFuturesPaperMetrics(closed).equity - closed.freeBalance) < 5.1e-5);
  }
});

test("ignores malformed or future-dated closed candles instead of triggering exits", () => {
  const opened = openFuturesPaperPosition(createFuturesPaperState(), market(), signal("LONG"), NOW);
  const originalCloseTime = opened.positions[0].lastProcessedCandleCloseTime;
  const invalidCandles = [
    { open: 100, high: 99, low: 101, close: 100, closeTime: NOW + 300_000 },
    { open: 100, high: 105, low: 97, close: 100, closeTime: NOW + 300_003 }
  ];

  for (const candle of invalidCandles) {
    const next = processFuturesPaperSnapshot(opened, [{
      ...market("BTCUSDT", 100),
      book: { bestBid: 99.9, bestAsk: 100.1, observedAt: NOW + 300_002 },
      markPriceObservedAt: NOW + 300_002,
      lastClosedCandle: candle
    }], [], NOW + 300_002);
    assert.equal(next.positions.length, 1, "invalid candle data must not close a position");
    assert.equal(next.positions[0].lastProcessedCandleCloseTime, originalCloseTime);
  }
});

test("LONG and SHORT funding plus TP1 remain consistent after JSON restore and final close", () => {
  for (const side of ["LONG", "SHORT"]) {
    const opened = openFuturesPaperPosition(
      createFuturesPaperState({ startingBalance: 100 }),
      market(),
      signal(side),
      NOW
    );
    const fundingTime = NOW + 10_000;
    const fundingHistory = [{ fundingTime, fundingRate: 0.0005, markPrice: 100 }];
    const funded = processFuturesPaperSnapshot(opened, [{
      ...market("BTCUSDT", 100),
      markPriceObservedAt: fundingTime,
      book: { bestBid: 99.9, bestAsk: 100.1, observedAt: fundingTime },
      fundingHistory
    }], [], fundingTime);
    const partialTime = NOW + 300_001;
    const partialMarket = side === "LONG"
      ? {
          ...market("BTCUSDT", 104.5),
          markPriceObservedAt: partialTime,
          book: { bestBid: 104.4, bestAsk: 104.6, observedAt: partialTime },
          lastClosedCandle: { open: 100, high: 105, low: 99.5, close: 104.5, closeTime: partialTime - 1 }
        }
      : {
          ...market("BTCUSDT", 95.5),
          markPriceObservedAt: partialTime,
          book: { bestBid: 95.4, bestAsk: 95.6, observedAt: partialTime },
          lastClosedCandle: { open: 100, high: 100.5, low: 95, close: 95.5, closeTime: partialTime - 1 }
        };
    const afterPartial = processFuturesPaperSnapshot(funded, [partialMarket], [], partialTime);
    assert.equal(afterPartial.positions.length, 1);
    assert.equal(afterPartial.positions[0].target1Done, true);

    const restored = JSON.parse(JSON.stringify(afterPartial));
    const replayed = processFuturesPaperSnapshot(restored, [{
      ...partialMarket,
      markPriceObservedAt: partialTime + 1,
      book: { bestBid: partialMarket.book.bestBid, bestAsk: partialMarket.book.bestAsk, observedAt: partialTime + 1 }
    }], [], partialTime + 1);
    assert.equal(replayed.positions[0].lastFundingTime, fundingTime);
    assert.equal(replayed.positions[0].target1Done, true);
    assert.equal(replayed.events.filter((event) => event.type === "FUNDING").length, 1);
    assert.equal(replayed.events.filter((event) => event.type === "PARTIAL_EXIT").length, 1);

    const exitPrice = side === "LONG" ? 106 : 94;
    const closed = closeFuturesPaperPosition(
      replayed,
      replayed.positions[0].id,
      exitPrice,
      "MANUAL",
      partialTime + 2
    );
    assert.equal(closed.positions.length, 0);
    assert.ok(
      Math.abs((closed.freeBalance - 100) - closed.trades[0].netPnl) < 1e-5,
      side + " funding, TP1, restored state and final close must reconcile"
    );
    assert.ok(Math.abs(getFuturesPaperMetrics(closed).equity - closed.freeBalance) < 5.1e-5);
  }
});

test("funding settlement remains idempotent after a JSON persistence round-trip for LONG and SHORT", () => {
  for (const side of ["LONG", "SHORT"]) {
    const opened = openFuturesPaperPosition(
      createFuturesPaperState({ startingBalance: 100 }),
      market(),
      signal(side),
      NOW
    );
    const fundingTime = NOW + 10_000;
    const fundingHistory = [{ fundingTime, fundingRate: 0.0005, markPrice: 100 }];
    const settled = processFuturesPaperSnapshot(opened, [{
      ...market("BTCUSDT", 100),
      book: { bestBid: 99.9, bestAsk: 100.1, observedAt: fundingTime },
      fundingHistory
    }], [], fundingTime);
    const persisted = JSON.parse(JSON.stringify(settled));
    const freeBalanceAfterFirstSettlement = persisted.freeBalance;
    const isolatedWalletAfterFirstSettlement = persisted.positions[0].isolatedWallet;
    const eventCountAfterFirstSettlement = persisted.events.filter((event) => event.type === "FUNDING").length;

    const restoredAndReplayed = processFuturesPaperSnapshot(persisted, [{
      ...market("BTCUSDT", 100),
      book: { bestBid: 99.9, bestAsk: 100.1, observedAt: fundingTime + 1_000 },
      markPriceObservedAt: fundingTime + 1_000,
      fundingHistory
    }], [], fundingTime + 1_000);

    assert.equal(restoredAndReplayed.positions[0].lastFundingTime, fundingTime);
    assert.equal(restoredAndReplayed.freeBalance, freeBalanceAfterFirstSettlement);
    assert.equal(restoredAndReplayed.positions[0].isolatedWallet, isolatedWalletAfterFirstSettlement);
    assert.equal(
      restoredAndReplayed.events.filter((event) => event.type === "FUNDING").length,
      eventCountAfterFirstSettlement
    );

    const closed = closeFuturesPaperPosition(
      restoredAndReplayed,
      restoredAndReplayed.positions[0].id,
      100,
      "MANUAL",
      fundingTime + 2_000
    );
    assert.equal(closed.positions.length, 0);
    assert.ok(
      Math.abs((closed.freeBalance - 100) - closed.trades[0].netPnl) < 1e-6,
      side + " persisted funding must reconcile to closed-trade net PnL exactly once"
    );
  }
});

test("ignores null or empty funding fields without advancing the settlement cursor", () => {
  const opened = openFuturesPaperPosition(
    createFuturesPaperState({ startingBalance: 100 }),
    market(),
    signal("LONG"),
    NOW
  );
  const fundingTime = NOW + 10_000;
  const malformed = processFuturesPaperSnapshot(opened, [{
    ...market("BTCUSDT", 100),
    book: { bestBid: 99.9, bestAsk: 100.1, observedAt: fundingTime },
    fundingHistory: [
      { fundingTime, fundingRate: null, markPrice: 100 },
      { fundingTime: "", fundingRate: 0.001, markPrice: 100 },
      { fundingTime: "   ", fundingRate: 0.001, markPrice: 100 },
      { fundingTime, fundingRate: "   ", markPrice: 100 },
      { fundingTime, fundingRate: false, markPrice: 100 },
      { fundingTime: fundingTime + 0.5, fundingRate: 0.001, markPrice: 100 }
    ]
  }], [], fundingTime);

  assert.equal(malformed.positions[0].lastFundingTime, 0);
  assert.equal(malformed.events.filter((event) => event.type === "FUNDING").length, 0);

  const validRetry = processFuturesPaperSnapshot(malformed, [{
    ...market("BTCUSDT", 100),
    book: { bestBid: 99.9, bestAsk: 100.1, observedAt: fundingTime + 1 },
    markPriceObservedAt: fundingTime + 1,
    fundingHistory: [{ fundingTime, fundingRate: 0.001, markPrice: 100 }]
  }], [], fundingTime + 1);

  assert.equal(validRetry.positions[0].lastFundingTime, fundingTime);
  assert.equal(validRetry.events.filter((event) => event.type === "FUNDING").length, 1);
});


test("uses supplied contract maintenance brackets for position estimates and liquidation checks", () => {
  const maintenanceMarginBrackets = [
    { notionalFloor: 0, notionalCap: 20, maintMarginRatio: 0.005, cum: 0 },
    { notionalFloor: 20, notionalCap: 1_000, maintMarginRatio: 0.02, cum: 0.3 }
  ];
  const opened = openFuturesPaperPosition(
    createFuturesPaperState({ startingBalance: 100 }),
    { ...market(), maintenanceMarginBrackets },
    signal("LONG"),
    NOW
  );
  assert.equal(opened.positions.length, 1);
  const position = opened.positions[0];
  assert.equal(position.liquidationEstimateType, "CONTRACT_BRACKET_ESTIMATE");
  assert.equal(position.maintenanceMarginRateUsed, 0.02);
  assert.ok(position.liquidationPrice < position.entryPrice);

  const bracketMark = Math.max(1, position.liquidationPrice - 1);
  const liquidationSnapshot = processFuturesPaperSnapshot(opened, [{
    ...market("BTCUSDT", bracketMark),
    maintenanceMarginBrackets,
    book: { bestBid: bracketMark - 0.1, bestAsk: bracketMark + 0.1, observedAt: NOW + 1 }
  }], [], NOW + 1);
  assert.equal(liquidationSnapshot.positions.length, 0);
  assert.equal(liquidationSnapshot.trades[0].exitReason, "LIQUIDATION");
});


test("fails closed when a supplied maintenance bracket schedule is malformed", () => {
  const malformedBrackets = [
    { notionalFloor: 0, notionalCap: 10, maintMarginRatio: 0.005, cum: 0 },
    { notionalFloor: 11, notionalCap: 100, maintMarginRatio: 0.01, cum: 0 }
  ];
  const rejected = openFuturesPaperPosition(
    createFuturesPaperState({ startingBalance: 100 }),
    { ...market(), maintenanceMarginBrackets: malformedBrackets },
    signal("LONG"),
    NOW
  );
  assert.equal(rejected.positions.length, 0);

  const opened = openFuturesPaperPosition(
    createFuturesPaperState({ startingBalance: 100 }),
    market(),
    signal("LONG"),
    NOW
  );
  const invalidSnapshot = processFuturesPaperSnapshot(opened, [{
    ...market("BTCUSDT", 99),
    maintenanceMarginBrackets: malformedBrackets,
    markPriceObservedAt: NOW + 1,
    book: { bestBid: 98.9, bestAsk: 99.1, observedAt: NOW + 1 }
  }], [], NOW + 1);
  assert.equal(invalidSnapshot.positions.length, 1);
  assert.equal(invalidSnapshot.positions[0].markPrice, opened.positions[0].markPrice);
});


test("does not apply historical funding without its associated settlement mark price", () => {
  const opened = openFuturesPaperPosition(
    createFuturesPaperState({ startingBalance: 100 }),
    market(),
    signal("LONG"),
    NOW
  );
  const fundingTime = NOW + 10_000;
  const missingMark = processFuturesPaperSnapshot(opened, [{
    ...market("BTCUSDT", 110),
    markPriceObservedAt: fundingTime,
    book: { bestBid: 109.9, bestAsk: 110.1, observedAt: fundingTime },
    fundingHistory: [{ fundingTime, fundingRate: 0.001, markPrice: null }]
  }], [], fundingTime);

  assert.equal(missingMark.positions[0].lastFundingTime, 0);
  assert.equal(missingMark.events.filter((event) => event.type === "FUNDING").length, 0);
  assert.equal(missingMark.freeBalance, opened.freeBalance);

  const validRetry = processFuturesPaperSnapshot(missingMark, [{
    ...market("BTCUSDT", 110),
    markPriceObservedAt: fundingTime + 1,
    book: { bestBid: 109.9, bestAsk: 110.1, observedAt: fundingTime + 1 },
    fundingHistory: [{ fundingTime, fundingRate: 0.001, markPrice: 100 }]
  }], [], fundingTime + 1);

  assert.equal(validRetry.positions[0].lastFundingTime, fundingTime);
  assert.equal(validRetry.events.filter((event) => event.type === "FUNDING").length, 1);
  assert.equal(validRetry.positions[0].fundingPaid, 100 * validRetry.positions[0].remainingQty * 0.001);
});

test("rejects boolean OHLC values and fractional close timestamps before processing a paper exit", () => {
  const opened = openFuturesPaperPosition(
    createFuturesPaperState({ startingBalance: 100 }),
    market(),
    signal("LONG"),
    NOW
  );
  const baseCandle = {
    open: 100,
    high: 105,
    low: 99,
    close: 104,
    closeTime: NOW + 1
  };
  for (const malformedCandle of [
    { ...baseCandle, open: true },
    { ...baseCandle, closeTime: NOW + 1.5 }
  ]) {
    const next = processFuturesPaperSnapshot(opened, [{
      ...market("BTCUSDT", 103),
      markPriceObservedAt: NOW + 2,
      book: { bestBid: 102.9, bestAsk: 103.1, observedAt: NOW + 2 },
      lastClosedCandle: malformedCandle
    }], [], NOW + 2);
    assert.equal(next.positions.length, 1);
    assert.equal(next.positions[0].lastProcessedCandleCloseTime, 0);
    assert.equal(next.positions[0].target1Done, false);
    assert.equal(next.events.filter((event) => event.type === "PARTIAL_EXIT").length, 0);
  }
});


test("trade net PnL reconciles wallet after TP1, funding and final close", () => {
  const startingBalance = 100;
  const opened = openFuturesPaperPosition(
    createFuturesPaperState({ startingBalance }), market(), signal("LONG"), NOW
  );
  assert.equal(opened.positions.length, 1);
  const fundingTime = NOW + 10_000;
  const funded = processFuturesPaperSnapshot(opened, [{
    ...market("BTCUSDT", 100),
    book: { bestBid: 99.9, bestAsk: 100.1, observedAt: fundingTime },
    fundingHistory: [{ fundingTime, fundingRate: 0.001, markPrice: 100 }]
  }], [], fundingTime);
  const partialTime = NOW + 300_001;
  const partial = processFuturesPaperSnapshot(funded, [{
    ...market("BTCUSDT", 105),
    markPriceObservedAt: partialTime,
    book: { bestBid: 104.9, bestAsk: 105.1, observedAt: partialTime },
    lastClosedCandle: {
      open: 100, high: 105, low: 100, close: 104.5,
      closeTime: NOW + 300_000
    }
  }], [], partialTime);
  assert.equal(partial.positions.length, 1);
  assert.equal(partial.positions[0].target1Done, true);
  const closed = closeFuturesPaperPosition(
    partial, partial.positions[0].id, 106, "MANUAL", partialTime + 1
  );
  assert.equal(closed.positions.length, 0);
  assert.ok(Math.abs(
    (closed.freeBalance - startingBalance) - closed.trades[0].netPnl
  ) < 1e-6, `wallet delta ${closed.freeBalance - startingBalance} != net PnL ${closed.trades[0].netPnl}`);
});


test("TP1 followed by later funding still reconciles after JSON restore for LONG and SHORT", () => {
  for (const side of ["LONG", "SHORT"]) {
    const startingBalance = 100;
    const opened = openFuturesPaperPosition(
      createFuturesPaperState({ startingBalance }), market(), signal(side), NOW
    );
    assert.equal(opened.positions.length, 1);

    const partialTime = NOW + 300_001;
    const partialMarket = side === "LONG"
      ? {
          ...market("BTCUSDT", 104.5),
          markPriceObservedAt: partialTime,
          book: { bestBid: 104.4, bestAsk: 104.6, observedAt: partialTime },
          lastClosedCandle: {
            open: 100, high: 105, low: 99.5, close: 104.5,
            closeTime: partialTime - 1
          }
        }
      : {
          ...market("BTCUSDT", 95.5),
          markPriceObservedAt: partialTime,
          book: { bestBid: 95.4, bestAsk: 95.6, observedAt: partialTime },
          lastClosedCandle: {
            open: 100, high: 100.5, low: 95, close: 95.5,
            closeTime: partialTime - 1
          }
        };
    const afterPartial = processFuturesPaperSnapshot(opened, [partialMarket], [], partialTime);
    assert.equal(afterPartial.positions.length, 1, side + " retains runner after TP1");
    assert.equal(afterPartial.positions[0].target1Done, true);

    const fundingTime = partialTime + 1_000;
    const funded = processFuturesPaperSnapshot(afterPartial, [{
      ...market("BTCUSDT", side === "LONG" ? 104.5 : 95.5),
      markPriceObservedAt: fundingTime,
      book: {
        bestBid: side === "LONG" ? 104.4 : 95.4,
        bestAsk: side === "LONG" ? 104.6 : 95.6,
        observedAt: fundingTime
      },
      fundingHistory: [{
        fundingTime,
        fundingRate: 0.001,
        markPrice: side === "LONG" ? 104.5 : 95.5
      }]
    }], [], fundingTime);
    assert.equal(funded.positions.length, 1, side + " remains open after post-TP1 funding");
    assert.equal(funded.events.filter((event) => event.type === "FUNDING").length, 1);

    const restored = JSON.parse(JSON.stringify(funded));
    const closeTime = fundingTime + 1_000;
    const closePrice = side === "LONG" ? 106 : 94;
    const closed = closeFuturesPaperPosition(
      restored, restored.positions[0].id, closePrice, "MANUAL", closeTime
    );
    assert.equal(closed.positions.length, 0);
    assert.ok(
      Math.abs((closed.freeBalance - startingBalance) - closed.trades[0].netPnl) < 1e-5,
      side + " TP1 then funding then restored final close must reconcile exactly once"
    );
    assert.ok(Math.abs(getFuturesPaperMetrics(closed).equity - closed.freeBalance) < 5.1e-5);
  }
});
