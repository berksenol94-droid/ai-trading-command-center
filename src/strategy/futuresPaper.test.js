import test from "node:test";
import assert from "node:assert/strict";
import {
  createFuturesPaperState, estimateFuturesLiquidationPrice, calculateFuturesPnl,
  openFuturesPaperPosition, closeFuturesPaperPosition, markFuturesPaperPositions, applyFuturesFunding,
  getFuturesPaperMetrics
} from "./futuresPaper.js";

const setup = () => {
  const state = createFuturesPaperState({ startingBalance: 100, leverage: 5, feeRate: 0, slippageRate: 0, maintenanceMarginRate: 0.005 });
  state.enabled = true;
  return state;
};

test("5x isolated LONG opens using virtual margin and estimates liquidation below entry", () => {
  const state = openFuturesPaperPosition(setup(), {
    symbol: "BTCUSDT", side: "LONG", entryPrice: 100, stopPrice: 95, targetPrice: 110, margin: 10, now: 1000
  });
  assert.equal(state.mode, "FUTURES_PAPER_ONLY");
  assert.equal(state.positions[0].notional, 50);
  assert.equal(state.positions[0].leverage, 5);
  assert.ok(state.positions[0].liquidationPrice < 100);
  assert.equal(state.balance, 90);
});

test("SHORT PnL is positive when mark price falls", () => {
  assert.equal(calculateFuturesPnl({ side: "SHORT", entryPrice: 100, markPrice: 90, quantity: 2 }), 20);
});

test("LONG and SHORT liquidation estimates are on the correct side of entry", () => {
  assert.ok(estimateFuturesLiquidationPrice({ entryPrice: 100, side: "LONG", leverage: 5 }) < 100);
  assert.ok(estimateFuturesLiquidationPrice({ entryPrice: 100, side: "SHORT", leverage: 5 }) > 100);
});

test("close returns isolated margin plus PnL and records net result", () => {
  const opened = openFuturesPaperPosition(setup(), {
    symbol: "ETHUSDT", side: "LONG", entryPrice: 100, stopPrice: 95, targetPrice: 110, margin: 10, now: 1000
  });
  const closed = closeFuturesPaperPosition(opened, opened.positions[0].id, 110, "TAKE_PROFIT", 2000);
  assert.equal(closed.positions.length, 0);
  assert.equal(closed.balance, 115);
  assert.equal(closed.trades[0].netPnl, 10);
});

test("paper engine rejects disabled state, invalid stop direction and overdrawn margin", () => {
  assert.throws(() => openFuturesPaperPosition(setup() && createFuturesPaperState(), {
    symbol: "BTCUSDT", side: "LONG", entryPrice: 100, stopPrice: 95, targetPrice: 110, margin: 10
  }), /kapalı/);
  assert.throws(() => openFuturesPaperPosition(setup(), {
    symbol: "BTCUSDT", side: "SHORT", entryPrice: 100, stopPrice: 95, targetPrice: 90, margin: 10
  }), /uyumsuz/);
  assert.throws(() => openFuturesPaperPosition(setup(), {
    symbol: "BTCUSDT", side: "LONG", entryPrice: 100, stopPrice: 95, targetPrice: 110, margin: 101
  }), /Yetersiz/);
});

test("mark-to-market records directional funding and metrics", () => {
  const opened = openFuturesPaperPosition(setup(), {
    symbol: "BTCUSDT", side: "LONG", entryPrice: 100, stopPrice: 95, targetPrice: 110, margin: 10, now: 1000
  });
  const marked = markFuturesPaperPositions(opened, { BTCUSDT: 105 }, 0.001);
  assert.equal(marked.positions[0].fundingPaid, 0.05);
  assert.equal(getFuturesPaperMetrics(marked).unrealizedPnl, 2.45);
});
