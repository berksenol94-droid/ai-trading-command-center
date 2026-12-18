import test from "node:test";
import assert from "node:assert/strict";
import { aggregateCandles, runBacktest, FIVE_MINUTES } from "./backtest.js";

function candle(index, overrides = {}) {
  const openTime = index * FIVE_MINUTES;
  const open = 100;
  return {
    openTime, open,
    high: 100.4, low: 99.6, close: 100,
    volume: 10, closeTime: openTime + FIVE_MINUTES - 1,
    ...overrides
  };
}
function longEvaluator(market) {
  const entry = market.price;
  return {
    symbol: market.symbol,
    decision: "LONG",
    score: 80,
    reasons: ["test trend confirmation"],
    tradePlan: { entry, stop: entry - 1, target1: entry + 1.5, target2: entry + 2.5 }
  };
}

test("15m aggregation excludes incomplete and non-contiguous groups", () => {
  const candles = [
    candle(0), candle(1), candle(2),
    candle(3), candle(5)
  ];
  const result = aggregateCandles(candles, 15);
  assert.equal(result.length, 1);
  assert.equal(result[0].openTime, 0);
  assert.equal(result[0].close, 100);
  assert.equal(result[0].volume, 30);
});

test("entries are filled at the next candle open, not the signal candle close", () => {
  const candles = [
    candle(0),
    candle(1, { close: 100.2 }),
    candle(2, { open: 100.21, high: 102.8, low: 100.1, close: 102.5 }),
    candle(3, { open: 103, high: 103.2, low: 102.8, close: 103 })
  ];
  const result = runBacktest({
    candlesBySymbol: { BTCUSDT: candles },
    startTime: candles[1].closeTime,
    endTime: candles[3].closeTime,
    evaluator: longEvaluator
  });
  assert.ok(result.trades.length >= 1);
  assert.equal(result.trades[0].openedAt, candles[2].openTime);
  const firstEntry = result.trades.find((trade) => trade.openedAt === candles[2].openTime);
  assert.ok(firstEntry);
  assert.ok(firstEntry.entryPrice > candles[2].open);
  assert.ok(firstEntry.estimatedCashRisk <= firstEntry.riskBudget + 0.0001);
  assert.equal(firstEntry.exitReason, "TAKE_PROFIT_2");
  assert.equal(result.metrics.bySide.LONG.trades, result.metrics.totalTrades);
  assert.equal(result.metrics.signalDiagnostics.technicalLongCandidates, result.metrics.signalDiagnostics.evaluatedCandles);
  assert.equal(result.metrics.signalDiagnostics.finalLongSignals, result.metrics.signalDiagnostics.evaluatedCandles);
  assert.equal(result.metrics.byScoreBand["75-84"].trades, result.metrics.totalTrades);
});

test("stop is assumed first when stop and target occur in the same candle", () => {
  const candles = [
    candle(0),
    candle(1),
    candle(2, { open: 100, high: 103, low: 98, close: 101 })
  ];
  const result = runBacktest({
    candlesBySymbol: { BTCUSDT: candles },
    startTime: candles[1].closeTime,
    endTime: candles[2].closeTime,
    evaluator: longEvaluator
  });
  assert.equal(result.trades.length, 1);
  assert.equal(result.trades[0].exitReason, "STOP_LOSS");
  assert.ok(result.metrics.estimatedFees > 0);
  assert.ok(result.metrics.estimatedSlippage > 0);
});

test("backtest rejects invalid settings and insufficient common candles", () => {
  assert.throws(() => runBacktest({
    candlesBySymbol: { BTCUSDT: [candle(0)] },
    startTime: 0,
    endTime: FIVE_MINUTES,
    settings: { startingBalance: 0 }
  }), /risk settings/);
  assert.throws(() => runBacktest({
    candlesBySymbol: { BTCUSDT: [candle(0)] },
    startTime: 0,
    endTime: FIVE_MINUTES
  }), /mum sayısı yetersiz/);
});

test("stop gap uses the worse candle open instead of the stop price", () => {
  const candles = [
    candle(0),
    candle(1),
    candle(2, { open: 100, high: 100.4, low: 99.6, close: 100 }),
    candle(3, { open: 98.5, high: 99.2, low: 98.1, close: 98.7 })
  ];
  const result = runBacktest({
    candlesBySymbol: { BTCUSDT: candles },
    startTime: candles[1].closeTime,
    endTime: candles[3].closeTime,
    evaluator: longEvaluator
  });
  assert.equal(result.trades.length, 1);
  assert.equal(result.trades[0].exitReason, "STOP_GAP");
  assert.ok(result.trades[0].exitPrice < 99);
  assert.equal(result.metrics.byExitReason.STOP_GAP.trades, 1);
});


test("fixed per-position leverage mode actually scales notional and net results", () => {
  const candles = [
    candle(0),
    candle(1),
    candle(2, { open: 100, high: 102.8, low: 100.1, close: 102.5 }),
    candle(3, { open: 103, high: 103.2, low: 102.8, close: 103 })
  ];
  const common = {
    candlesBySymbol: { BTCUSDT: candles },
    startTime: candles[1].closeTime,
    endTime: candles[3].closeTime,
    evaluator: longEvaluator
  };
  const run = (leverage) => runBacktest({
    ...common,
    settings: {
      startingBalance: 100,
      maxLeverage: leverage,
      targetLeverage: leverage,
      positionSizingMode: "FIXED_PER_POSITION_LEVERAGE"
    }
  });
  const threeX = run(3);
  const tenX = run(10);
  assert.equal(threeX.trades.length, 1);
  assert.equal(tenX.trades.length, 1);
  assert.ok(threeX.trades[0].leverage > 2.9 && threeX.trades[0].leverage <= 3);
  assert.ok(tenX.trades[0].leverage > 9.9 && tenX.trades[0].leverage <= 10);
  assert.ok(tenX.trades[0].notional > threeX.trades[0].notional * 3);
  assert.notEqual(tenX.metrics.netPnl, threeX.metrics.netPnl);
  assert.ok(tenX.trades[0].estimatedRiskPctOfEquity > threeX.trades[0].estimatedRiskPctOfEquity);
});

test("risk-budget sizing remains the default and preserves the configured risk budget", () => {
  const candles = [
    candle(0),
    candle(1),
    candle(2, { open: 100, high: 102.8, low: 100.1, close: 102.5 }),
    candle(3, { open: 103, high: 103.2, low: 102.8, close: 103 })
  ];
  const result = runBacktest({
    candlesBySymbol: { BTCUSDT: candles },
    startTime: candles[1].closeTime,
    endTime: candles[3].closeTime,
    evaluator: longEvaluator
  });
  assert.equal(result.trades.length, 1);
  assert.equal(result.trades[0].sizingMode, "RISK_BUDGET");
  assert.ok(result.trades[0].estimatedCashRisk <= result.trades[0].riskBudget + 0.0001);
});


test("backtest diagnostics separate technical LONG and SHORT candidates from final signals", () => {
  const candles = [candle(0), candle(1), candle(2), candle(3)];
  const evaluator = (market) => {
    if (market.symbol === "BTCUSDT") return longEvaluator(market);
    const entry = market.price;
    return {
      symbol: market.symbol,
      technicalDecision: "SHORT",
      decision: "WAIT",
      score: -80,
      status: "DERIVATIVES_FILTERED",
      tradePlan: null
    };
  };
  const result = runBacktest({
    candlesBySymbol: { BTCUSDT: candles, ETHUSDT: candles },
    startTime: candles[1].closeTime,
    endTime: candles[3].closeTime,
    evaluator
  });
  const diagnostics = result.metrics.signalDiagnostics;
  assert.ok(diagnostics.technicalLongCandidates > 0);
  assert.ok(diagnostics.technicalShortCandidates > 0);
  assert.ok(diagnostics.finalLongSignals > 0);
  assert.equal(diagnostics.finalShortSignals, 0);
  assert.equal(diagnostics.shortFilteredByDerivatives, diagnostics.technicalShortCandidates);
});


test("historical funding settlements reduce LONG PnL and are included in funding metrics", () => {
  const candles = [candle(0), candle(1), candle(2), candle(3)];
  const common = {
    candlesBySymbol: { BTCUSDT: candles },
    startTime: candles[1].closeTime,
    endTime: candles[3].closeTime,
    evaluator: longEvaluator
  };
  const withoutFunding = runBacktest(common);
  const withFunding = runBacktest({
    ...common,
    derivativesBySymbol: { BTCUSDT: { funding: [
      { fundingTime: candles[2].closeTime, fundingRate: 0.001, markPrice: 100 }
    ] } }
  });
  assert.equal(withFunding.trades.length, 1);
  assert.ok(withFunding.trades[0].fundingPaid > 0);
  assert.ok(withFunding.metrics.estimatedFundingPayments > 0);
  assert.ok(Math.abs((withoutFunding.metrics.netPnl - withFunding.metrics.netPnl) - withFunding.metrics.estimatedFundingPayments) < 0.00001);
});

test("historical funding credits SHORT positions when the funding rate is positive", () => {
  const candles = [candle(0), candle(1), candle(2), candle(3)];
  const shortEvaluator = (market) => ({
    symbol: market.symbol,
    decision: "SHORT",
    score: -80,
    tradePlan: { entry: market.price, stop: market.price + 1, target1: market.price - 1.5, target2: market.price - 2.5 }
  });
  const common = {
    candlesBySymbol: { BTCUSDT: candles },
    startTime: candles[1].closeTime,
    endTime: candles[3].closeTime,
    evaluator: shortEvaluator
  };
  const withoutFunding = runBacktest(common);
  const withFunding = runBacktest({
    ...common,
    derivativesBySymbol: { BTCUSDT: { funding: [
      { fundingTime: candles[2].closeTime, fundingRate: 0.001, markPrice: 100 }
    ] } }
  });
  assert.equal(withFunding.trades.length, 1);
  assert.ok(withFunding.trades[0].fundingPaid < 0);
  assert.ok(withFunding.metrics.estimatedFundingPayments < 0);
  assert.ok(withFunding.metrics.netPnl > withoutFunding.metrics.netPnl);
});

test("funding settlements before position entry are not charged to the new position", () => {
  const candles = [candle(0), candle(1), candle(2), candle(3)];
  const result = runBacktest({
    candlesBySymbol: { BTCUSDT: candles },
    startTime: candles[1].closeTime,
    endTime: candles[3].closeTime,
    evaluator: longEvaluator,
    derivativesBySymbol: { BTCUSDT: { funding: [
      { fundingTime: candles[1].closeTime, fundingRate: 0.01, markPrice: 100 }
    ] } }
  });
  assert.equal(result.trades.length, 1);
  assert.equal(result.trades[0].fundingPaid || 0, 0);
  assert.equal(result.metrics.estimatedFundingPayments, 0);
});


test("spread and slippage are separate execution costs and both reduce LONG net PnL", () => {
  const candles = [
    candle(0), candle(1),
    candle(2, { open: 100, high: 102.8, low: 100.1, close: 102.5 }),
    candle(3, { open: 103, high: 103.2, low: 102.8, close: 103 })
  ];
  const common = {
    candlesBySymbol: { BTCUSDT: candles },
    startTime: candles[1].closeTime,
    endTime: candles[3].closeTime,
    evaluator: longEvaluator
  };
  const baseline = runBacktest({ ...common, settings: { minNetRewardRisk: 0, spreadRate: 0, slippageRate: 0 } });
  const spreadOnly = runBacktest({ ...common, settings: { minNetRewardRisk: 0, spreadRate: 0.002, slippageRate: 0 } });
  const slippageOnly = runBacktest({ ...common, settings: { minNetRewardRisk: 0, spreadRate: 0, slippageRate: 0.002 } });
  assert.ok(baseline.trades.length >= 1);
  assert.ok(spreadOnly.trades.length >= 1);
  assert.ok(slippageOnly.trades.length >= 1);
  assert.ok(spreadOnly.metrics.estimatedSpread > 0);
  assert.equal(spreadOnly.metrics.estimatedSlippage, 0);
  assert.equal(slippageOnly.metrics.estimatedSpread, 0);
  assert.ok(slippageOnly.metrics.estimatedSlippage > 0);
  assert.ok(spreadOnly.metrics.netPnl < baseline.metrics.netPnl);
  assert.ok(slippageOnly.metrics.netPnl < baseline.metrics.netPnl);
});

test("spread rate must be non-negative", () => {
  assert.throws(() => runBacktest({
    candlesBySymbol: { BTCUSDT: [candle(0), candle(1)] },
    startTime: 0,
    endTime: FIVE_MINUTES,
    settings: { spreadRate: -0.001 }
  }), /risk settings/);
});


test("future candles cannot change the indicators visible at an earlier signal timestamp", () => {
  const base = [
    candle(0, { close: 100 }), candle(1, { close: 100.1 }),
    candle(2, { open: 100.1, high: 100.5, low: 99.9, close: 100.2 }),
    candle(3, { open: 100.2, high: 100.6, low: 100, close: 100.3 })
  ];
  const futureShock = [
    candle(4, { open: 500, high: 900, low: 400, close: 850 }),
    candle(5, { open: 850, high: 1200, low: 800, close: 1100 })
  ];
  const firstSnapshot = (candles) => {
    let snapshot = null;
    runBacktest({
      candlesBySymbol: { BTCUSDT: candles },
      startTime: base[1].closeTime,
      endTime: base[2].closeTime,
      settings: { minNetRewardRisk: 0 },
      evaluator: (market) => {
        if (!snapshot) snapshot = {
          price: market.price,
          fiveMinutePrice: market.timeframes["5m"].price,
          fifteenMinuteEma20: market.timeframes["15m"].ema20,
          oneHourEma20: market.timeframes["1h"].ema20,
          fourHourEma20: market.timeframes["4h"].ema20
        };
        return { decision: "WAIT", score: 0, reasons: [], tradePlan: null };
      }
    });
    return snapshot;
  };
  assert.deepEqual(firstSnapshot(base), firstSnapshot([...base, ...futureShock]));
});

test("higher timeframe aggregation never exposes a candle before its close timestamp", () => {
  const candles = Array.from({ length: 36 }, (_, index) => candle(index, {
    close: 100 + index,
    high: 100.5 + index,
    low: 99.5 + index
  }));
  const result = aggregateCandles(candles, 60);
  assert.equal(result.length, 3);
  for (const hourly of result) {
    assert.equal(hourly.closeTime, hourly.openTime + 60 * 60 * 1000 - 1);
    assert.ok(hourly.closeTime <= candles.at(-1).closeTime);
  }
});


test("spot long-only mode never opens SHORT positions", () => {
  const candles = [candle(0), candle(1), candle(2), candle(3)];
  const shortEvaluator = (market) => ({
    symbol: market.symbol,
    decision: "SHORT",
    score: -80,
    tradePlan: { entry: market.price, stop: market.price + 1, target1: market.price - 1.5, target2: market.price - 2.5 }
  });
  const result = runBacktest({
    candlesBySymbol: { BTCUSDT: candles },
    startTime: candles[1].closeTime,
    endTime: candles[3].closeTime,
    settings: { startingBalance: 100, maxLeverage: 1, allowShort: false },
    evaluator: shortEvaluator
  });
  assert.equal(result.trades.length, 0);
  assert.equal(result.metrics.bySide.SHORT.trades, 0);
  assert.equal(result.settings.maxLeverage, 1);
  assert.equal(result.settings.allowShort, false);
});


test("Spot backtest enforces cash-funded 1x exposure and reports the market mode", () => {
  const candles = Array.from({ length: 12 }, (_, index) =>
    candle(index, { high: 101, low: 99, close: 100, open: 100 })
  );
  const spotEvaluator = (market) => ({
    symbol: market.symbol,
    decision: "LONG",
    score: 80,
    reasons: ["spot cash test"],
    tradePlan: { entry: 100, stop: 90, target1: 150, target2: 200 }
  });
  const result = runBacktest({
    candlesBySymbol: { BTCUSDT: candles, ETHUSDT: candles },
    startTime: candles[1].closeTime,
    endTime: candles[11].closeTime,
    settings: { marketType: "SPOT", startingBalance: 100, maxLeverage: 1, allowShort: false, maxOpenPositions: 2 },
    evaluator: spotEvaluator
  });
  assert.equal(result.settings.marketType, "SPOT");
  assert.equal(result.settings.maxLeverage, 1);
  assert.equal(result.settings.allowShort, false);
  assert.ok(result.trades.length > 0);
  assert.ok(result.trades.every((trade) => trade.side === "LONG"));
  assert.ok(result.trades.reduce((sum, trade) => sum + trade.notional, 0) <= 100.01);
  assert.ok(result.metrics.endingBalance >= 0);
});

test("Spot backtest rejects leverage and short-enabled configurations", () => {
  const candles = [candle(0), candle(1), candle(2)];
  assert.throws(() => runBacktest({
    candlesBySymbol: { BTCUSDT: candles },
    startTime: candles[0].closeTime,
    endTime: candles[2].closeTime,
    settings: { marketType: "SPOT", maxLeverage: 2, allowShort: false },
    evaluator: longEvaluator
  }), /Spot backtest requires LONG-only and maxLeverage=1/);
  assert.throws(() => runBacktest({
    candlesBySymbol: { BTCUSDT: candles },
    startTime: candles[0].closeTime,
    endTime: candles[2].closeTime,
    settings: { marketType: "SPOT", maxLeverage: 1, allowShort: true },
    evaluator: longEvaluator
  }), /Spot backtest requires LONG-only and maxLeverage=1/);
  assert.throws(() => runBacktest({
    candlesBySymbol: { BTCUSDT: candles },
    startTime: candles[0].closeTime,
    endTime: candles[2].closeTime,
    settings: { marketType: "SPOT", maxLeverage: 1, allowShort: false, positionSizingMode: "FIXED_PER_POSITION_LEVERAGE" },
    evaluator: longEvaluator
  }), /Spot backtest requires LONG-only and maxLeverage=1/);
});

test("Futures backtest requires mark-price candles and applies mark-based liquidation", () => {
  const candles = Array.from({ length: 4 }, (_, index) => candle(index, {
    symbol: "BTCUSDT", timeframe: "5m", source: "BINANCE_USDM_FUTURES",
    open: 100, high: 100.5, low: 99.8, close: 100.1
  }));
  const markCandles = candles.map((item, index) => ({
    ...item,
    source: "BINANCE_USDM_MARK_PRICE",
    low: index === 2 ? 40 : item.low
  }));
  const evaluator = (market) => ({
    symbol: market.symbol, decision: "LONG", score: 80,
    tradePlan: { entry: market.price, stop: market.price - 0.1,
      target1: market.price + 0.2, target2: market.price + 1 }
  });
  assert.throws(() => runBacktest({
    candlesBySymbol: { BTCUSDT: candles },
    startTime: candles[1].openTime,
    endTime: candles[3].closeTime,
    settings: { marketType: "FUTURES", maxLeverage: 5 },
    evaluator
  }), /requires validated Binance USD-M mark-price candles/);
  const result = runBacktest({
    candlesBySymbol: { BTCUSDT: candles },
    markPriceCandlesBySymbol: { BTCUSDT: markCandles },
    derivativesBySymbol: { BTCUSDT: { funding: [] } },
    startTime: candles[1].openTime,
    endTime: candles[3].closeTime,
    settings: { marketType: "FUTURES", maxLeverage: 5, allowShort: true },
    evaluator
  });
  assert.equal(result.settings.marketType, "FUTURES");
  assert.equal(result.trades[0].exitReason, "LIQUIDATION");
  assert.equal(result.trades[0].leverage, 5);
  assert.ok(result.trades[0].liquidationPrice > 0);
  assert.ok(result.trades[0].netPnl >= -result.trades[0].initialMargin);
});
