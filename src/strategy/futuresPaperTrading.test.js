import test from "node:test";
import assert from "node:assert/strict";
import {
  createFuturesPaperState,
  getFuturesPaperMetrics,
  processFuturesPaperSnapshot,
  closeFuturesPaperPosition
} from "./futuresPaperTrading.js";

const NOW = 1_800_000_000_000;
const STEP = 300000;

function market({ time = NOW, markPrice = 100, markLow = 99, contractLow = 99.5 } = {}) {
  const openTime = Math.floor(time / STEP) * STEP - STEP;
  const closeTime = openTime + STEP - 1;
  return {
    symbol: "BTCUSDT",
    price: markPrice,
    markPrice,
    markObservedAt: time,
    filters: { minQty: 0.001, maxQty: 1000, stepSize: 0.001, minNotional: 5, tickSize: 0.01 },
    funding: [],
    candles: [{
      symbol: "BTCUSDT", timeframe: "5m", openTime, closeTime,
      open: 100, high: 101, low: contractLow, close: 100,
      volume: 10, source: "BINANCE_USDM_FUTURES"
    }],
    markCandles: [{
      symbol: "BTCUSDT", timeframe: "5m", openTime, closeTime,
      open: 100, high: 101, low: markLow, close: markPrice,
      source: "BINANCE_USDM_MARK_PRICE"
    }]
  };
}

function longSignal() {
  return {
    symbol: "BTCUSDT", decision: "LONG", score: 80,
    tradePlan: { stop: 99, target1: 102, target2: 104 }
  };
}

test("opens virtual isolated Futures LONG with risk sizing and liquidation estimate", () => {
  const state = createFuturesPaperState({ startingBalance: 100, leverage: 5, maxLeverage: 5 });
  state.enabled = true;
  const next = processFuturesPaperSnapshot(state, [market()], [longSignal()], NOW);
  assert.equal(next.mode, "PAPER_ONLY");
  assert.equal(next.marketType, "FUTURES");
  assert.equal(next.positions.length, 1);
  assert.equal(next.positions[0].side, "LONG");
  assert.equal(next.positions[0].liquidationPrice > 0, true);
  assert.ok(next.positions[0].margin > 0);
  assert.equal(next.positions[0].leverage, 5);
  assert.ok(next.balance < 100);
  assert.ok(getFuturesPaperMetrics(next).equity <= 100);
});

test("reconciles virtual wallet equity with cumulative trade net PnL after funding and manual close", () => {
  const state = createFuturesPaperState({ startingBalance: 100, leverage: 5, maxLeverage: 5 });
  state.enabled = true;
  const opened = processFuturesPaperSnapshot(state, [market()], [longSignal()], NOW);
  assert.equal(opened.positions.length, 1);

  const settlementTime = NOW + 60_000;
  const nextTime = NOW + STEP;
  const settlementMarket = market({ time: nextTime, markPrice: 100 });
  settlementMarket.funding = [{
    symbol: "BTCUSDT", fundingTime: settlementTime,
    fundingRate: 0.0001, markPrice: 100, source: "BINANCE_USDM_FUTURES"
  }];
  const settled = processFuturesPaperSnapshot(opened, [settlementMarket], [], nextTime);
  assert.equal(settled.positions.length, 1);
  assert.ok(settled.trades[0].fundingPaid > 0);

  const closeTime = nextTime + 60_000;
  const closed = closeFuturesPaperPosition(
    settled, "BTCUSDT", market({ time: closeTime, markPrice: 101 }), closeTime
  );
  assert.equal(closed.positions.length, 0);
  assert.equal(closed.trades[0].status, "CLOSED");
  assert.ok(Math.abs(
    (closed.balance - closed.initialBalance) - closed.trades[0].netPnl
  ) < 0.00002);
  assert.ok(Math.abs(
    closed.balance - (100 + closed.trades[0].netPnl)
  ) < 0.00002);
});

test("applies funding and liquidates virtual LONG using mark-price candle", () => {
  const state = createFuturesPaperState({ startingBalance: 100, leverage: 5, maxLeverage: 5 });
  state.enabled = true;
  const opened = processFuturesPaperSnapshot(state, [market()], [longSignal()], NOW);
  const settlementTime = NOW + 60 * 60 * 1000;
  const nextTime = NOW + 8 * 60 * 60 * 1000;
  const nextMarket = market({ time: nextTime, markPrice: 100, markLow: 99, contractLow: 99.5 });
  const history = Array.from({ length: (nextTime - NOW) / STEP }, (_, index) => {
    const openTime = NOW + index * STEP;
    const closeTime = openTime + STEP - 1;
    const liquidationBar = index === (nextTime - NOW) / STEP - 1;
    return {
      symbol: "BTCUSDT", timeframe: "5m", openTime, closeTime,
      open: 100, high: 101, low: 99.5, close: 100,
      volume: 10, source: "BINANCE_USDM_FUTURES",
      markOpen: 100, markHigh: 101, markLow: liquidationBar ? 40 : 99.5,
      markClose: 100
    };
  });
  nextMarket.candles = history.map(({ markOpen, markHigh, markLow, markClose, ...item }) => item);
  nextMarket.markCandles = history.map((item) => ({
    symbol: item.symbol, timeframe: item.timeframe,
    openTime: item.openTime, closeTime: item.closeTime,
    open: item.markOpen, high: item.markHigh, low: item.markLow,
    close: item.markClose, source: "BINANCE_USDM_MARK_PRICE"
  }));
  nextMarket.funding = [{
    symbol: "BTCUSDT", fundingTime: settlementTime,
    fundingRate: 0.0001, markPrice: 100, source: "BINANCE_USDM_FUTURES"
  }];
  const closed = processFuturesPaperSnapshot(opened, [nextMarket], [{
    symbol: "BTCUSDT", decision: "WAIT"
  }], nextTime);
  assert.equal(closed.positions.length, 0);
  assert.equal(closed.trades[0].exitReason, "LIQUIDATION");
  assert.ok(closed.trades[0].fundingPaid > 0);
  assert.ok(closed.trades[0].netPnl >= -opened.trades[0].initialMargin);
  assert.ok(closed.events.some((event) => event.type === "FUNDING"));
});

test("opens SHORT when enabled and supports manual virtual close", () => {
  const state = createFuturesPaperState({ startingBalance: 100, leverage: 5, maxLeverage: 5 });
  state.enabled = true;
  const signal = {
    symbol: "BTCUSDT", decision: "SHORT", score: 80,
    tradePlan: { stop: 101, target1: 98, target2: 96 }
  };
  const opened = processFuturesPaperSnapshot(state, [market()], [signal], NOW);
  assert.equal(opened.positions[0].side, "SHORT");
  const closed = closeFuturesPaperPosition(opened, "BTCUSDT", market({ time: NOW + 60000, markPrice: 99 }), NOW + 60000);
  assert.equal(closed.positions.length, 0);
  assert.equal(closed.trades[0].exitReason, "MANUAL_PAPER_CLOSE");
});

test("daily loss lock blocks new virtual Futures positions", () => {
  const state = createFuturesPaperState({ startingBalance: 100 });
  state.enabled = true;
  state.balance = 98;
  state.day = new Date(NOW).toISOString().slice(0, 10);
  state.dayStartEquity = 100;
  const next = processFuturesPaperSnapshot(state, [market()], [longSignal()], NOW);
  assert.equal(next.positions.length, 0);
  assert.ok(next.events.some((event) => event.type === "DAILY_LOCK"));
});

test("pauses Futures paper automation when contract or mark candles have a gap", () => {
  const state = createFuturesPaperState({ startingBalance: 100 });
  state.enabled = true;
  const opened = processFuturesPaperSnapshot(state, [market()], [longSignal()], NOW);
  assert.equal(opened.positions.length, 1);
  const gapTime = NOW + 2 * STEP;
  const gapMarket = market({ time: gapTime });
  const paused = processFuturesPaperSnapshot(opened, [gapMarket], [], gapTime);
  assert.equal(paused.enabled, false);
  assert.equal(paused.positions.length, 1);
  assert.ok(paused.events.some((event) => event.type === "DATA_GAP_PAUSE"));
  const blocked = processFuturesPaperSnapshot({ ...paused, enabled: true }, [gapMarket], [longSignal()], gapTime + 15000);
  assert.equal(blocked.enabled, false);
  assert.equal(blocked.positions.length, 1);
});

test("pauses an open Futures paper position when mark-price candles are stale", () => {
  const state = createFuturesPaperState({ startingBalance: 100 });
  state.enabled = true;
  const opened = processFuturesPaperSnapshot(state, [market()], [longSignal()], NOW);
  const staleTime = NOW + 15 * 60 * 1000;
  const staleMarket = {
    ...market({ time: NOW }),
    markObservedAt: staleTime
  };
  const paused = processFuturesPaperSnapshot(opened, [staleMarket], [], staleTime);
  assert.equal(paused.enabled, false);
  assert.equal(paused.positions[0].dataGapPaused, true);
  assert.ok(paused.events.some((event) => event.type === "DATA_GAP_PAUSE"));
});

test("applies Futures market lot step and rejects below-minimum notional", () => {
  const state = createFuturesPaperState({ startingBalance: 100, leverage: 5, maxLeverage: 5 });
  state.enabled = true;
  const adjusted = market();
  adjusted.filters = { minQty: 0.01, maxQty: 100, stepSize: 0.01, minNotional: 5, tickSize: 0.1 };
  const opened = processFuturesPaperSnapshot(state, [adjusted], [longSignal()], NOW);
  assert.equal(opened.positions.length, 1);
  assert.equal(opened.positions[0].remainingQty * 100 % 1, 0);
  const rejectedState = createFuturesPaperState({ startingBalance: 100, leverage: 5, maxLeverage: 5 });
  rejectedState.enabled = true;
  adjusted.filters.minNotional = 100000;
  const rejected = processFuturesPaperSnapshot(rejectedState, [adjusted], [longSignal()], NOW);
  assert.equal(rejected.positions.length, 0);
});

test("fails closed when active Futures market filters are missing", () => {
  const state = createFuturesPaperState({ startingBalance: 100 });
  state.enabled = true;
  const withoutFilters = market();
  delete withoutFilters.filters;
  const next = processFuturesPaperSnapshot(state, [withoutFilters], [longSignal()], NOW);
  assert.equal(next.positions.length, 0);
});

test("records partial take-profit fills separately and preserves the remaining isolated position", () => {
  const state = createFuturesPaperState({ startingBalance: 100, leverage: 5, maxLeverage: 5 });
  state.enabled = true;
  const opened = processFuturesPaperSnapshot(state, [market()], [longSignal()], NOW);
  assert.equal(opened.positions.length, 1);
  const nextTime = NOW + STEP;
  const nextMarket = market({ time: nextTime, markPrice: 102.5, markLow: 101.5, contractLow: 101.5 });
  nextMarket.candles = [{
    symbol: "BTCUSDT", timeframe: "5m", openTime: NOW, closeTime: NOW + STEP - 1,
    open: 100, high: 103, low: 101.5, close: 102.5, volume: 10,
    source: "BINANCE_USDM_FUTURES"
  }];
  nextMarket.markCandles = [{
    symbol: "BTCUSDT", timeframe: "5m", openTime: NOW, closeTime: NOW + STEP - 1,
    open: 100, high: 103, low: 101.5, close: 102.5,
    source: "BINANCE_USDM_MARK_PRICE"
  }];
  const partial = processFuturesPaperSnapshot(opened, [nextMarket], [{ symbol: "BTCUSDT", decision: "WAIT" }], nextTime);
  assert.equal(partial.positions.length, 1);
  assert.equal(partial.positions[0].target1Done, true);
  assert.ok(partial.positions[0].remainingQty < partial.positions[0].initialQty);
  assert.equal(partial.trades[0].status, "OPEN");
  assert.equal(partial.trades[0].partialExits.length, 1);
  assert.equal(partial.trades[0].partialExits[0].reason, "TAKE_PROFIT_1");
  assert.ok(partial.trades[0].partialExits[0].fee > 0);
  assert.ok(partial.trades[0].partialExits[0].marginReturned > 0);
});


test("debits isolated margin for funding only when the virtual Futures wallet is insufficient", () => {
  const state = createFuturesPaperState({ startingBalance: 100, leverage: 5, maxLeverage: 5 });
  state.enabled = true;
  const opened = processFuturesPaperSnapshot(state, [market()], [longSignal()], NOW);
  assert.equal(opened.positions.length, 1);
  const beforeMargin = opened.positions[0].margin;
  const beforeLiquidation = opened.positions[0].liquidationPrice;
  const starved = { ...opened, balance: 0 };
  const fundingTime = NOW + 5 * 60 * 1000;
  const nextTime = NOW + 15 * 60 * 1000;
  const nextMarket = market({ time: nextTime, markPrice: 100 });
  nextMarket.funding = [{
    symbol: "BTCUSDT", fundingTime, fundingRate: 0.01,
    markPrice: 100, source: "BINANCE_USDM_FUTURES"
  }];
  const settled = processFuturesPaperSnapshot(starved, [nextMarket], [], nextTime);
  const position = settled.positions[0];
  assert.ok(position.margin < beforeMargin);
  assert.ok(position.liquidationPrice > beforeLiquidation);
  assert.equal(settled.balance, 0);
  assert.ok(position.fundingPaid > 0);
  assert.ok(settled.events.some((event) =>
    event.type === "FUNDING" && event.marginDebit > 0 && event.walletDebit === 0
  ));
});

test("liquidates immediately when a funding debit pushes isolated collateral below maintenance margin", () => {
  const state = createFuturesPaperState({ startingBalance: 100, leverage: 5, maxLeverage: 5 });
  state.enabled = true;
  const opened = processFuturesPaperSnapshot(state, [market()], [longSignal()], NOW);
  assert.equal(opened.positions.length, 1);
  const isolatedMargin = opened.positions[0].margin;
  const starved = { ...opened, balance: 0 };
  const nextTime = NOW + 15 * 60 * 1000;
  const nextMarket = market({ time: nextTime, markPrice: 100 });
  nextMarket.funding = [{
    symbol: "BTCUSDT", fundingTime: NOW + 5 * 60 * 1000,
    fundingRate: 1, markPrice: 100, source: "BINANCE_USDM_FUTURES"
  }];
  const settled = processFuturesPaperSnapshot(starved, [nextMarket], [], nextTime);
  assert.equal(settled.positions.length, 0);
  assert.equal(settled.trades[0].status, "CLOSED");
  assert.equal(settled.trades[0].exitReason, "LIQUIDATION");
  const funding = settled.events.find((event) => event.type === "FUNDING");
  assert.ok(funding.marginDebit > isolatedMargin);
  assert.ok(settled.events.some((event) =>
    event.type === "EXIT" && event.message.includes("LIQUIDATION")
  ));
});

test("settles funding direction correctly for SHORT: positive rates credit and negative rates debit the paper wallet", () => {
  const state = createFuturesPaperState({ startingBalance: 100, leverage: 5, maxLeverage: 5 });
  state.enabled = true;
  const shortSignal = {
    symbol: "BTCUSDT", decision: "SHORT", score: 80,
    tradePlan: { stop: 101, target1: 98, target2: 96 }
  };
  const opened = processFuturesPaperSnapshot(state, [market()], [shortSignal], NOW);
  assert.equal(opened.positions.length, 1);
  const initialBalance = opened.balance;
  const initialMargin = opened.positions[0].margin;
  const nextTime = NOW + STEP;
  const receiptMarket = market({ time: nextTime, markPrice: 100 });
  receiptMarket.candles[0].high = 100.5;
  receiptMarket.markCandles[0].high = 100.5;
  receiptMarket.funding = [{
    symbol: "BTCUSDT", fundingTime: NOW + 60_000,
    fundingRate: 0.001, markPrice: 100, source: "BINANCE_USDM_FUTURES"
  }];
  const received = processFuturesPaperSnapshot(opened, [receiptMarket], [], nextTime);
  assert.ok(received.balance > initialBalance);
  assert.equal(received.positions[0].margin, initialMargin);
  assert.ok(received.positions[0].fundingPaid < 0);
  assert.ok(received.trades[0].fundingPaid < 0);

  const paymentMarket = market({ time: nextTime + STEP, markPrice: 100 });
  paymentMarket.candles[0].high = 100.5;
  paymentMarket.markCandles[0].high = 100.5;
  paymentMarket.funding = [{
    symbol: "BTCUSDT", fundingTime: NOW + 2 * STEP,
    fundingRate: -0.001, markPrice: 100, source: "BINANCE_USDM_FUTURES"
  }];
  const paid = processFuturesPaperSnapshot(received, [paymentMarket], [], nextTime + STEP);
  assert.ok(paid.balance < received.balance);
  assert.equal(paid.positions[0].margin, initialMargin);
  assert.ok(paid.positions[0].fundingPaid > received.positions[0].fundingPaid);
  assert.ok(paid.events.some((event) => event.type === "FUNDING" && event.payment > 0));
});
