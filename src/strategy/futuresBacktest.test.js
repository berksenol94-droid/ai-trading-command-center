import test from "node:test";
import assert from "node:assert/strict";
import { FUTURES_BACKTEST_DEFAULTS, runFuturesBacktest } from "./futuresBacktest.js";

const T = Date.parse("2026-01-01T00:00:00Z");
const bars = (rows) => rows.map((r, i) => ({
  openTime: T + i * 300000, closeTime: T + (i + 1) * 300000 - 1,
  open: r[0], high: r[1], low: r[2], close: r[3]
}));
const longSignal = (closeTime) => ({
  signalCandleCloseTime: closeTime, decision: "LONG",
  tradePlan: { stop: 98, target1: 103, target2: 106 }
});
const shortSignal = (closeTime) => ({
  signalCandleCloseTime: closeTime, decision: "SHORT",
  tradePlan: { stop: 102, target1: 97, target2: 94 }
});

test("Futures backtest is isolated, paper-only and hard-capped at 5x", () => {
  assert.equal(FUTURES_BACKTEST_DEFAULTS.leverage, 5);
  const result = runFuturesBacktest({
    candlesBySymbol: { BTCUSDT: bars([[100,101,99,100],[100,101,99,100],[100,107,99,106]]) },
    signalsBySymbol: { BTCUSDT: [longSignal(T + 300000 - 1)] }
  },);
  assert.equal(result.mode, "BINANCE_USDM_FUTURES_HISTORICAL_PAPER");
  assert.equal(result.marginMode, "ISOLATED");
  assert.equal(result.settings.leverage, 5);
  assert.ok(result.trades.length >= 1);
  assert.equal(result.trades[0].marginMode, "ISOLATED");
});

test("fills only on the candle after the signal candle; no same-candle lookahead", () => {
  const result = runFuturesBacktest({
    candlesBySymbol: { BTCUSDT: bars([[100,107,99,106],[100,101,99,100],[100,101,99,100]]) },
    signalsBySymbol: { BTCUSDT: [longSignal(T + 300000 - 1)] }
  });
  assert.equal(result.trades.length, 1);
  assert.equal(result.trades[0].openedAt, T + 300000);
});

test("supports SHORT positions and separates LONG/SHORT statistics", () => {
  const result = runFuturesBacktest({
    candlesBySymbol: { ETHUSDT: bars([[100,101,99,100],[100,101,99,100],[95,101,93,94]]) },
    signalsBySymbol: { ETHUSDT: [shortSignal(T + 300000 - 1)] }
  });
  assert.equal(result.trades[0].side, "SHORT");
  assert.equal(result.metrics.bySide.SHORT.trades, 1);
  assert.equal(result.metrics.bySide.LONG.trades, 0);
});

test("stop wins when stop and target are both touched in the same OHLC candle", () => {
  const result = runFuturesBacktest({
    candlesBySymbol: { BTCUSDT: bars([[100,101,99,100],[100,101,99,100],[100,107,97,103]]) },
    signalsBySymbol: { BTCUSDT: [longSignal(T + 300000 - 1)] }
  });
  assert.equal(result.trades[0].exitReason, "STOP_LOSS");
});

test("charges positive funding to LONG and credits it to SHORT", () => {
  const long = runFuturesBacktest({
    candlesBySymbol: { BTCUSDT: bars([[100,101,99,100],[100,101,99,100],[100,101,99,100]]) },
    signalsBySymbol: { BTCUSDT: [longSignal(T + 300000 - 1)] },
    fundingBySymbol: { BTCUSDT: [{ fundingTime: T + 300000 + 1, fundingRate: 0.001, markPrice: 100 }] }
  });
  const short = runFuturesBacktest({
    candlesBySymbol: { BTCUSDT: bars([[100,101,99,100],[100,101,99,100],[100,101,99,100]]) },
    signalsBySymbol: { BTCUSDT: [shortSignal(T + 300000 - 1)] },
    fundingBySymbol: { BTCUSDT: [{ fundingTime: T + 300000 + 1, fundingRate: 0.001, markPrice: 100 }] }
  });
  assert.ok(long.metrics.fundingNetPaid > 0);
  assert.ok(short.metrics.fundingNetPaid < 0);
  assert.ok(long.trades[0].fundingPaid > 0, "LONG records positive funding paid");
  assert.ok(short.trades[0].fundingPaid < 0, "SHORT records funding received as a negative paid amount");
});

test("rejects invalid settings and insufficient candle history", () => {
  assert.throws(() => runFuturesBacktest({
    candlesBySymbol: { BTCUSDT: bars([[100,101,99,100]]) }
  }), /two chronological candles/);
  assert.throws(() => runFuturesBacktest({
    candlesBySymbol: { BTCUSDT: bars([[100,101,99,100],[100,101,99,100]]) },
    settings: { feeRate: -1 }
  }), /settings are invalid/);
});

test("leverage override above five is clamped, never accepted", () => {
  const result = runFuturesBacktest({
    candlesBySymbol: { BTCUSDT: bars([[100,101,99,100],[100,101,99,100]]) },
    settings: { leverage: 20, maxLeverage: 10 }
  });
  assert.equal(result.settings.leverage, 5);
});

test("applies isolated liquidation before stop when a candle crosses the liquidation threshold", () => {
  const result = runFuturesBacktest({
    candlesBySymbol: { BTCUSDT: bars([[100,101,99,100],[100,101,99,100],[100,101,60,70]]) },
    signalsBySymbol: { BTCUSDT: [longSignal(T + 300000 - 1)] }
  });
  assert.equal(result.trades[0].exitReason, "LIQUIDATION");
});

test("uses each symbol's own previous closed candle when timelines have gaps", () => {
  const btc = [
    { openTime: T, closeTime: T + 300000 - 1, open: 100, high: 101, low: 99, close: 100 },
    { openTime: T + 600000, closeTime: T + 900000 - 1, open: 100, high: 101, low: 99, close: 100 },
    { openTime: T + 1200000, closeTime: T + 1500000 - 1, open: 100, high: 101, low: 99, close: 100 }
  ];
  const eth = [
    { openTime: T + 300000, closeTime: T + 600000 - 1, open: 100, high: 101, low: 99, close: 100 },
    { openTime: T + 900000, closeTime: T + 1200000 - 1, open: 100, high: 101, low: 99, close: 100 },
    { openTime: T + 1500000, closeTime: T + 1800000 - 1, open: 100, high: 101, low: 99, close: 100 }
  ];
  const result = runFuturesBacktest({
    candlesBySymbol: { BTCUSDT: btc, ETHUSDT: eth },
    signalsBySymbol: { ETHUSDT: [longSignal(T + 600000 - 1)] }
  });
  const trade = result.trades.find((item) => item.symbol === "ETHUSDT");
  assert.ok(trade);
  assert.equal(trade.openedAt, T + 900000);
});

test("uses mark-price OHLC for liquidation instead of contract traded OHLC", () => {
  const contract = bars([[100,101,99,100],[100,101,99,100],[100,101,99,100]]);
  const mark = bars([[100,101,99,100],[100,101,99,100],[100,101,60,70]]);
  const result = runFuturesBacktest({
    candlesBySymbol: { BTCUSDT: contract },
    markPriceCandlesBySymbol: { BTCUSDT: mark },
    signalsBySymbol: { BTCUSDT: [longSignal(T + 300000 - 1)] }
  });
  assert.equal(result.trades[0].exitReason, "LIQUIDATION");
});

test("fails closed when supplied mark-price history misses a contract candle", () => {
  const contract = bars([[100,101,99,100],[100,101,99,100]]);
  const mark = bars([[100,101,99,100]]);
  assert.throws(() => runFuturesBacktest({
    candlesBySymbol: { BTCUSDT: contract },
    markPriceCandlesBySymbol: { BTCUSDT: mark }
  }), /mark-price candles do not cover/);
});

test("final equity curve closes at the realized end-of-test balance", () => {
  const result = runFuturesBacktest({
    candlesBySymbol: { BTCUSDT: bars([[100,101,99,100],[100,101,99,100],[100,101,99,100]]) },
    signalsBySymbol: { BTCUSDT: [longSignal(T + 300000 - 1)] }
  });
  assert.equal(result.equityCurve.at(-1).equity, result.metrics.endingBalance);
});

test("allows a pre-fold warmup signal to enter on the first out-of-sample candle", () => {
  const candles = bars([[100,101,99,100],[100,101,99,100],[100,101,99,100]]);
  const result = runFuturesBacktest({
    candlesBySymbol: { BTCUSDT: candles },
    signalsBySymbol: { BTCUSDT: [longSignal(T + 300000 - 1)] },
    startTime: T + 600000 - 1,
    endTime: T + 900000 - 1
  });
  assert.equal(result.trades.length, 1);
  assert.equal(result.trades[0].openedAt, T + 300000);
});

test("applies Binance quantity step, minimum quantity and notional filters", () => {
  const result = runFuturesBacktest({
    candlesBySymbol: { BTCUSDT: bars([[100,101,99,100],[100,101,99,100],[100,101,99,100]]) },
    contractInfoBySymbol: {
      BTCUSDT: { tickSize: 0.5, stepSize: 0.1, minQty: 0.1, maxQty: 100, minNotional: 5 }
    },
    signalsBySymbol: { BTCUSDT: [longSignal(T + 300000 - 1)] }
  });
  assert.equal(result.settings.exchangeFiltersApplied, true);
  assert.equal(result.trades[0].quantity, 0.2);
});

test("rejects incomplete exchange-filter metadata when filter enforcement is requested", () => {
  assert.throws(() => runFuturesBacktest({
    candlesBySymbol: { BTCUSDT: bars([[100,101,99,100],[100,101,99,100]]) },
    contractInfoBySymbol: {}
  }), /filters are missing/);
});

test("rejects invalid risk, margin and position-count settings", () => {
  const candlesBySymbol = { BTCUSDT: bars([[100,101,99,100],[100,101,99,100]]) };
  assert.throws(() => runFuturesBacktest({ candlesBySymbol, settings: { riskPerTrade: Infinity } }), /settings are invalid/);
  assert.throws(() => runFuturesBacktest({ candlesBySymbol, settings: { maxOpenPositions: 0 } }), /settings are invalid/);
  assert.throws(() => runFuturesBacktest({ candlesBySymbol, settings: { maintenanceMarginRate: 0.9, liquidationFeeRate: 0.2 } }), /settings are invalid/);
});


test("does not substitute contract close for a missing historical funding settlement mark price", () => {
  const result = runFuturesBacktest({
    candlesBySymbol: { BTCUSDT: bars([[100,101,99,100],[100,101,99,100],[100,101,99,100]]) },
    signalsBySymbol: { BTCUSDT: [longSignal(T + 300000 - 1)] },
    fundingBySymbol: { BTCUSDT: [{ fundingTime: T + 300000 + 1, fundingRate: 0.001 }] }
  });
  assert.equal(result.metrics.fundingNetPaid, 0);
  assert.equal(result.trades[0].fundingPaid, 0);
});

test("anchors Futures quantity steps at minQty and enforces maxNotional", () => {
  const result = runFuturesBacktest({
    candlesBySymbol: { BTCUSDT: bars([[100,101,99,100],[100,101,99,100],[100,101,99,100]]) },
    contractInfoBySymbol: {
      BTCUSDT: { tickSize: 0.5, stepSize: 0.003, minQty: 0.002, maxQty: 100, minNotional: 0.1 }
    },
    signalsBySymbol: { BTCUSDT: [longSignal(T + 300000 - 1)] }
  });
  assert.equal(result.trades.length, 1);
  const units = (result.trades[0].quantity - 0.002) / 0.003;
  assert.ok(Math.abs(units - Math.round(units)) < 1e-8);

  const capped = runFuturesBacktest({
    candlesBySymbol: { BTCUSDT: bars([[100,101,99,100],[100,101,99,100],[100,101,99,100]]) },
    contractInfoBySymbol: {
      BTCUSDT: { tickSize: 0.5, stepSize: 0.001, minQty: 0.001, maxQty: 100, minNotional: 0.1, maxNotional: 5 }
    },
    signalsBySymbol: { BTCUSDT: [longSignal(T + 300000 - 1)] }
  });
  assert.equal(capped.trades.length, 0);
});

test("rounds LONG stop down and target up to conservative Binance price ticks", () => {
  const result = runFuturesBacktest({
    candlesBySymbol: { BTCUSDT: bars([[100,101,99,100],[100,101,99,100],[100,101,99,100]]) },
    contractInfoBySymbol: {
      BTCUSDT: { tickSize: 0.5, stepSize: 0.001, minQty: 0.001, maxQty: 100, minNotional: 0.1 }
    },
    signalsBySymbol: { BTCUSDT: [{
      signalCandleCloseTime: T + 300000 - 1, decision: "LONG",
      tradePlan: { stop: 98.2, target1: 103, target2: 106.2 }
    }] }
  });
  assert.equal(result.trades.length, 1);
  assert.equal(result.trades[0].stop, 98);
  assert.equal(result.trades[0].target2, 106.5);
});
