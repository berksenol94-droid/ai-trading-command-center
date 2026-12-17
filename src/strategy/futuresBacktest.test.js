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
