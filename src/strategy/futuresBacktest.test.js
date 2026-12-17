import test from "node:test";
import assert from "node:assert/strict";
import { runFuturesPaperBacktest } from "./futuresBacktest.js";
import { FIVE_MINUTES } from "./backtest.js";

function candle(index, overrides = {}, symbol = "BTCUSDT") {
  const openTime = index * FIVE_MINUTES;
  return {
    symbol, timeframe: "5m", source: "BINANCE_USDM_FUTURES",
    openTime, closeTime: openTime + FIVE_MINUTES - 1,
    open: 100, high: 100.5, low: 99.8, close: 100.1,
    volume: 10, quoteVolume: 1000, tradeCount: 10,
    takerBuyBaseVolume: 5, takerBuyQuoteVolume: 500,
    ...overrides
  };
}

test("strict Futures wrapper requires contract, mark and funding histories", () => {
  const rows = [candle(0), candle(1), candle(2)];
  assert.throws(() => runFuturesPaperBacktest({
    candlesBySymbol: { BTCUSDT: rows },
    markPriceCandlesBySymbol: { BTCUSDT: [] },
    derivativesBySymbol: { BTCUSDT: { funding: [] } },
    startTime: rows[0].openTime,
    endTime: rows[2].closeTime
  }), /separate validated contract, mark-price and funding data/);
});

test("strict Futures wrapper runs a virtual LONG and applies funding and mark-price liquidation", () => {
  const rows = [
    candle(0),
    candle(1),
    candle(2, { open: 100, high: 100.5, low: 100, close: 100.2 }),
    candle(3, { open: 100.2, high: 100.4, low: 100.1, close: 100.3 })
  ];
  const marks = rows.map((item, index) => ({
    ...item,
    source: "BINANCE_USDM_MARK_PRICE",
    low: index === 2 ? 40 : item.low
  }));
  const funding = [{
    symbol: "BTCUSDT",
    fundingTime: rows[2].closeTime,
    fundingRate: 0.0001,
    markPrice: 100,
    source: "BINANCE_USDM_FUTURES"
  }];
  const report = runFuturesPaperBacktest({
    candlesBySymbol: { BTCUSDT: rows },
    markPriceCandlesBySymbol: { BTCUSDT: marks },
    derivativesBySymbol: { BTCUSDT: { funding } },
    startTime: rows[1].openTime,
    endTime: rows[3].closeTime,
    evaluator: (market) => ({
      symbol: market.symbol,
      decision: "LONG",
      score: 80,
      tradePlan: {
        entry: market.price,
        stop: market.price - 0.1,
        target1: market.price + 0.2,
        target2: market.price + 1
      }
    })
  });
  assert.equal(report.settings.marketType, "FUTURES");
  assert.equal(report.trades[0].exitReason, "LIQUIDATION");
  assert.equal(report.trades[0].leverage, 5);
  assert.ok(report.trades[0].initialMargin > 0);
  assert.ok(report.trades[0].liquidationPrice > 0);
  assert.ok(report.metrics.estimatedFundingPayments > 0);
});

test("strict Futures wrapper validates leverage ceiling and funding order", () => {
  const rows = [candle(0), candle(1), candle(2)];
  const marks = rows.map((item) => ({ ...item, source: "BINANCE_USDM_MARK_PRICE" }));
  const base = {
    candlesBySymbol: { BTCUSDT: rows },
    markPriceCandlesBySymbol: { BTCUSDT: marks },
    derivativesBySymbol: { BTCUSDT: { funding: [] } },
    startTime: rows[0].openTime,
    endTime: rows[2].closeTime
  };
  assert.throws(() => runFuturesPaperBacktest({
    ...base, settings: { maxLeverage: 126 }
  }), /leverage or direction settings are invalid/);
  assert.throws(() => runFuturesPaperBacktest({
    ...base, settings: { maxLeverage: 5, targetLeverage: 6 }
  }), /Futures leverage or liquidation assumptions are invalid/);
  assert.throws(() => runFuturesPaperBacktest({
    ...base,
    derivativesBySymbol: { BTCUSDT: { funding: [
      { symbol: "BTCUSDT", fundingTime: 2, fundingRate: 0, markPrice: 100, source: "BINANCE_USDM_FUTURES" },
      { symbol: "BTCUSDT", fundingTime: 1, fundingRate: 0, markPrice: 100, source: "BINANCE_USDM_FUTURES" }
    ] } }
  }), /funding history is malformed or unordered/);
});

test("caps aggregate isolated initial margin at available virtual equity", () => {
  const symbols = ["BTCUSDT", "ETHUSDT"];
  const candlesBySymbol = {};
  const markPriceCandlesBySymbol = {};
  for (const symbol of symbols) {
    candlesBySymbol[symbol] = [0, 1, 2].map((index) =>
      candle(index, { low: 99.8, high: 100.5, close: 100.1 }, symbol)
    );
    markPriceCandlesBySymbol[symbol] = candlesBySymbol[symbol].map((item) => ({
      ...item, source: "BINANCE_USDM_MARK_PRICE"
    }));
  }
  const report = runFuturesPaperBacktest({
    candlesBySymbol,
    markPriceCandlesBySymbol,
    derivativesBySymbol: Object.fromEntries(symbols.map((symbol) => [symbol, { funding: [] }])),
    startTime: 0,
    endTime: 2 * FIVE_MINUTES - 1,
    settings: { startingBalance: 100, maxLeverage: 5, targetLeverage: 1, maxOpenPositions: 2 },
    evaluator: (market) => ({
      symbol: market.symbol,
      decision: "LONG",
      tradePlan: {
        entry: market.price,
        stop: market.price - 1,
        target1: market.price + 1.5,
        target2: market.price + 3
      }
    })
  });
  const totalInitialMargin = report.trades.reduce((sum, trade) => sum + trade.initialMargin, 0);
  assert.ok(totalInitialMargin <= 100 + 1e-6);
  assert.ok(report.trades.every((trade) => trade.leverage === 1));
});
