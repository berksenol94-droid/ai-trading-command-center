import test from "node:test";
import assert from "node:assert/strict";
import { createPaperState, getPaperMetrics, processPaperSnapshot, closePaperPosition } from "./paperTrading.js";

function market(symbol="BTCUSDT", price=100, time=Date.now()) {
  return { symbol, price, binanceBook: { bestBid: price * 0.9999, bestAsk: price * 1.0001, observedAt: time }, exchangeFilters: { stepSize: 0.000001, minQty: 0.000001, maxQty: 1000000, minNotional: 5, source: "TEST" }, candles: [{ open: price, high: price, low: price, close: price, closeTime: time }] };
}
function signal(symbol="BTCUSDT", decision="LONG", entry=100) {
  const stop = decision === "LONG" ? entry - 1 : entry + 1;
  return { symbol, decision, strategyVersion:"0.1.0", tradePlan: { entry, stop, target1: decision === "LONG" ? entry + 1.5 : entry - 1.5, target2: decision === "LONG" ? entry + 2.5 : entry - 2.5 } };
}

test("paper mode starts paused with 100 USDT and no positions", () => {
  const state = createPaperState();
  assert.equal(state.enabled, false);
  assert.equal(state.balance, 100);
  assert.equal(state.positions.length, 0);
});
test("auto paper entry sizes risk at 0.5% and stays within a cash-funded 1x spot ceiling", () => {
  const now = Date.now();
  const state = createPaperState({ startingBalance:100 });
  state.enabled = true;
  const next = processPaperSnapshot(state, [market("BTCUSDT",100,now)], [signal()], now);
  assert.equal(next.positions.length, 1);
  assert.ok(next.positions[0].initialQty * Math.abs(100-next.positions[0].stop) <= 0.501);
  assert.ok(next.positions[0].initialQty * 100 <= 100);
  assert.equal(next.settings.maxLeverage, 1);
  assert.equal(next.settings.allowShort, false);
  assert.ok(next.balance < 100 - next.trades[0].entryFee);
  assert.equal(next.settings.maxOpenPositions, 2);
});
test("duplicate candle does not open duplicate position", () => {
  const now=Date.now(); const state=createPaperState(); state.enabled=true;
  const first=processPaperSnapshot(state,[market("BTCUSDT",100,now)],[signal()],now);
  const second=processPaperSnapshot(first,[market("BTCUSDT",100,now)],[signal()],now+1000);
  assert.equal(second.trades.length,1);
});
test("stop is evaluated before target when both touched in same candle", () => {
  const now=Date.now(); const state=createPaperState(); state.enabled=true;
  const opened=processPaperSnapshot(state,[market("BTCUSDT",100,now)],[signal()],now);
  const candle={open:100,high:103,low:98,close:101,closeTime:now+300000};
  const next=processPaperSnapshot(opened,[{symbol:"BTCUSDT",price:101,candles:[candle]}],[],now+300001);
  assert.equal(next.positions.length,0);
  assert.equal(next.trades[0].exitReason,"STOP_LOSS");
});
test("take profit one partially exits and moves stop to entry", () => {
  const now=Date.now(); const state=createPaperState(); state.enabled=true;
  const opened=processPaperSnapshot(state,[market("BTCUSDT",100,now)],[signal()],now);
  const candle={open:100,high:102,low:100.5,close:101.5,closeTime:now+300000};
  const next=processPaperSnapshot(opened,[{symbol:"BTCUSDT",price:101.5,candles:[candle]}],[],now+300001);
  assert.equal(next.positions.length,1);
  assert.equal(next.positions[0].target1Done,true);
  assert.equal(next.positions[0].stop,next.positions[0].entry);
  assert.ok(next.trades[0].partialExits.length===1);
});
test("manual close records a closed trade", () => {
  const now=Date.now(); const state=createPaperState(); state.enabled=true;
  const opened=processPaperSnapshot(state,[market("BTCUSDT",100,now)],[signal()],now);
  const closed=closePaperPosition(opened,"BTCUSDT",101);
  assert.equal(closed.positions.length,0);
  assert.equal(closed.trades[0].status,"CLOSED");
});
test("stale candle does not create a position", () => {
  const now=Date.now(); const state=createPaperState(); state.enabled=true;
  const next=processPaperSnapshot(state,[market("BTCUSDT",100,now-20*60*1000)],[signal()],now);
  assert.equal(next.positions.length,0);
});
test("WAIT signals never open positions", () => {
  const now=Date.now(); const state=createPaperState(); state.enabled=true;
  const next=processPaperSnapshot(state,[market("BTCUSDT",100,now)],[signal("BTCUSDT","WAIT")],now);
  assert.equal(next.positions.length,0);
});

test("spot portfolio exposure cannot exceed available cash", () => {
  const now=Date.now();
  const state=createPaperState({ startingBalance:100, riskPerTrade:0.5, maxLeverage:1 });
  state.enabled=true;
  const next=processPaperSnapshot(
    state,
    [market("BTCUSDT",100,now), market("ETHUSDT",100,now)],
    [signal("BTCUSDT","LONG"), signal("ETHUSDT","LONG")],
    now
  );
  const exposure=next.positions.reduce((sum,p)=>sum+p.remainingQty*p.entry,0);
  assert.ok(exposure <= 100.01);
  assert.ok(next.balance >= -0.000001);
});

test("only the two strongest fresh opportunities are opened", () => {
  const now = Date.now();
  const state = createPaperState({ startingBalance: 100, maxOpenPositions: 2 });
  state.enabled = true;
  const markets = ["BTCUSDT", "ETHUSDT", "SOLUSDT"].map((symbol) => market(symbol, 100, now));
  const signals = [
    { ...signal("BTCUSDT"), score: 70 },
    { ...signal("ETHUSDT"), score: 92 },
    { ...signal("SOLUSDT"), score: 81 }
  ];
  const next = processPaperSnapshot(state, markets, signals, now);
  assert.equal(next.positions.length, 2);
  assert.deepEqual(next.positions.map((position) => position.symbol).sort(), ["ETHUSDT", "SOLUSDT"]);
});

test("spot paper mode blocks SHORT re-entry after a completed stop", () => {
  const now = Date.now();
  const state = createPaperState();
  state.enabled = true;
  const opened = processPaperSnapshot(state, [market("BTCUSDT", 100, now)], [signal()], now);
  const stopCandle = { open: 100, high: 100.5, low: 98.5, close: 99, closeTime: now + 300000 };
  const stopped = processPaperSnapshot(opened, [{ symbol: "BTCUSDT", price: 99, candles: [stopCandle] }], [signal()], now + 300001);
  assert.equal(stopped.positions.length, 0);
  assert.ok(stopped.events.some((event) => event.type === "RESCAN" && event.symbol === "BTCUSDT"));
  const nextCandle = { open: 99, high: 99.5, low: 98.8, close: 99.2, closeTime: now + 600000 };
  const rescanned = processPaperSnapshot(stopped, [{ symbol: "BTCUSDT", price: 99.2, candles: [nextCandle] }], [signal("BTCUSDT", "SHORT", 99.2)], now + 600001);
  assert.equal(rescanned.positions.length, 0);
});

test("invalid TP1/TP2 ordering is rejected", () => {
  const now = Date.now();
  const state = createPaperState();
  state.enabled = true;
  const invalid = signal();
  invalid.tradePlan.target1 = 102;
  invalid.tradePlan.target2 = 101;
  const next = processPaperSnapshot(state, [market("BTCUSDT", 100, now)], [invalid], now);
  assert.equal(next.positions.length, 0);
});

test("daily loss limit blocks new paper entries and records a risk lock", () => {
  const now = Date.now();
  const state = createPaperState({ startingBalance: 100, dailyLossLimit: 0.015 });
  state.enabled = true;
  state.balance = 98.4;
  state.dayStartEquity = 100;
  const next = processPaperSnapshot(
    state,
    [market("BTCUSDT", 100, now)],
    [signal("BTCUSDT", "LONG", 100)],
    now
  );
  assert.equal(next.positions.length, 0);
  assert.equal(next.trades.length, 0);
  assert.equal(next.dailyLockRecorded, true);
  assert.ok(next.events.some((event) => event.type === "RISK_LOCK"));
});

test("paper trading remains disabled unless explicitly enabled", () => {
  const now = Date.now();
  const state = createPaperState();
  const next = processPaperSnapshot(
    state,
    [market("BTCUSDT", 100, now)],
    [signal("BTCUSDT", "LONG", 100)],
    now
  );
  assert.equal(next.enabled, false);
  assert.equal(next.positions.length, 0);
  assert.equal(next.trades.length, 0);
});

test("entry and exit fees plus slippage are reflected exactly once in closed trade PnL", () => {
  for (const side of ["LONG"]) {
    const now = Date.now();
    const state = createPaperState({ startingBalance: 100 });
    state.enabled = true;
    const opened = processPaperSnapshot(
      state,
      [market("BTCUSDT", 100, now)],
      [signal("BTCUSDT", side, 100)],
      now
    );
    assert.equal(opened.positions.length, 1);
    const position = opened.positions[0];
    const trade = opened.trades[0];
    const entryFee = position.entry * position.initialQty * opened.settings.feeRate;
    assert.ok(Math.abs(opened.balance - (100 - position.entry * position.initialQty - entryFee)) < 1e-8);
    const exitMarketPrice = side === "LONG" ? 101 : 99;
    const exitFill = side === "LONG"
      ? exitMarketPrice * (1 - opened.settings.slippageRate)
      : exitMarketPrice * (1 + opened.settings.slippageRate);
    const gross = (exitFill - position.entry) * (side === "LONG" ? 1 : -1) * position.remainingQty;
    const exitFee = Math.abs(exitFill * position.remainingQty) * opened.settings.feeRate;
    const expectedNet = -entryFee + gross - exitFee;
    const closed = closePaperPosition(opened, "BTCUSDT", exitMarketPrice);
    assert.equal(closed.positions.length, 0);
    assert.equal(closed.trades[0].status, "CLOSED");
    assert.ok(Math.abs(closed.trades[0].netPnl - expectedNet) < 1e-6);
    assert.ok(Math.abs((closed.balance - 100) - expectedNet) < 1e-6);
    assert.ok(Math.abs(getPaperMetrics(closed).realizedPnl - expectedNet) < 1e-4);
    assert.equal(trade.entryFee, opened.trades[0].entryFee);
  }
});

test("open-position equity marks include estimated exit fees without charging them to balance", () => {
  const now = Date.now();
  const state = createPaperState({ startingBalance: 100 });
  state.enabled = true;
  const opened = processPaperSnapshot(state, [market("BTCUSDT", 100, now)], [signal()], now);
  const position = opened.positions[0];
  const expectedExitFee = position.lastPrice * position.remainingQty * opened.settings.feeRate;
  const actualEntryFee = position.entry * position.initialQty * opened.settings.feeRate;
  assert.ok(Math.abs(opened.balance - (100 - position.entry * position.initialQty - actualEntryFee)) < 1e-8);
  assert.ok(Math.abs(getPaperMetrics(opened).equity - (100 - (position.entry - position.lastPrice) * position.remainingQty - actualEntryFee - expectedExitFee)) < 1e-4);
});

test("position sizing keeps stop-out loss within risk budget after fees and slippage", () => {
  for (const side of ["LONG"]) {
    const now = Date.now();
    const state = createPaperState({ startingBalance: 100, riskPerTrade: 0.005 });
    state.enabled = true;
    const opened = processPaperSnapshot(
      state,
      [market("BTCUSDT", 100, now)],
      [signal("BTCUSDT", side, 100)],
      now
    );
    assert.equal(opened.positions.length, 1);
    const position = opened.positions[0];
    const trade = opened.trades[0];
    const stopped = closePaperPosition(opened, "BTCUSDT", position.stop, "STOP_LOSS");
    const actualLoss = -stopped.trades[0].netPnl;
    assert.ok(actualLoss <= trade.riskBudget + 1e-6,
      side + " stop-out loss " + actualLoss + " exceeded risk budget " + trade.riskBudget);
  }
});


test("WIFUSDT scanner candidates can open fee-aware paper positions", () => {
  const now = Date.now();
  const state = createPaperState({ startingBalance: 100, riskPerTrade: 0.005 });
  state.enabled = true;
  const entry = 0.5;
  const wifSignal = {
    ...signal("WIFUSDT", "LONG", entry),
    tradePlan: {
      entry,
      stop: entry * 0.98,
      target1: entry * 1.04,
      target2: entry * 1.06
    }
  };
  const opened = processPaperSnapshot(
    state,
    [market("WIFUSDT", entry, now)],
    [wifSignal],
    now
  );
  assert.equal(opened.positions.length, 1);
  assert.equal(opened.positions[0].symbol, "WIFUSDT");
  assert.ok(opened.trades[0].netRewardRisk >= opened.settings.minNetRewardRisk);
  const stopped = closePaperPosition(opened, "WIFUSDT", opened.positions[0].stop, "STOP_LOSS");
  assert.equal(stopped.positions.length, 0);
  assert.ok(-stopped.trades[0].netPnl <= opened.trades[0].riskBudget + 1e-6);
});


test("spot paper accounting reserves quote cash and returns sale proceeds on close", () => {
  const now = Date.now();
  const state = createPaperState({ startingBalance: 100 });
  state.enabled = true;
  const opened = processPaperSnapshot(state, [market("BTCUSDT", 100, now)], [signal()], now);
  const position = opened.positions[0];
  const entryNotional = position.entry * position.initialQty;
  assert.ok(opened.balance < 100);
  assert.ok(Math.abs(opened.balance - (100 - entryNotional - opened.trades[0].entryFee)) < 1e-6);
  assert.ok(Math.abs(getPaperMetrics(opened).equity - (100 - (position.entry - position.lastPrice) * position.remainingQty - opened.trades[0].entryFee - position.lastPrice * position.remainingQty * opened.settings.feeRate)) < 1e-4);
  const closed = closePaperPosition(opened, "BTCUSDT", 101);
  assert.equal(closed.positions.length, 0);
  assert.ok(closed.balance > opened.balance);
  assert.ok(Math.abs(closed.balance - (100 + closed.trades[0].netPnl)) < 1e-5);
});

test("spot paper mode rejects SHORT signals even if supplied by a caller", () => {
  const now = Date.now();
  const state = createPaperState();
  state.enabled = true;
  const next = processPaperSnapshot(state, [market("BTCUSDT", 100, now)], [signal("BTCUSDT", "SHORT")], now);
  assert.equal(next.positions.length, 0);
  assert.equal(next.trades.length, 0);
});


test("open spot inventory does not appear as realized loss", () => {
  const now = Date.now();
  const state = createPaperState({ startingBalance: 100 });
  state.enabled = true;
  const opened = processPaperSnapshot(state, [market("BTCUSDT", 100, now)], [signal()], now);
  const metrics = getPaperMetrics(opened);
  assert.equal(metrics.realizedPnl, 0);
  assert.ok(metrics.balance < 100);
  assert.ok(metrics.equity < 100);
  const closed = closePaperPosition(opened, "BTCUSDT", 101);
  assert.ok(Math.abs(getPaperMetrics(closed).realizedPnl - closed.trades[0].netPnl) < 0.0001);
});


test("spot paper LONG entry uses the current best ask when an order-book snapshot exists", () => {
  const now = Date.now();
  const state = createPaperState({ startingBalance: 100, minNetRewardRisk: 1 });
  state.enabled = true;
  const marketWithBook = { ...market("BTCUSDT", 100, now), binanceBook: { bestBid: 100, bestAsk: 100.1, observedAt: now } };
  const opened = processPaperSnapshot(state, [marketWithBook], [signal("BTCUSDT", "LONG", 100)], now);
  assert.equal(opened.positions.length, 1);
  assert.ok(opened.positions[0].entry > 100.1);
});


test("spot paper mode fails closed when Binance exchange filters are missing", () => {
  const now = Date.now();
  const state = createPaperState({ startingBalance: 100 });
  state.enabled = true;
  const item = market("BTCUSDT", 100, now);
  delete item.exchangeFilters;
  const next = processPaperSnapshot(state, [item], [signal()], now);
  assert.equal(next.positions.length, 0);
  assert.equal(next.trades.length, 0);
});

test("spot paper mode rejects orders below Binance minimum notional", () => {
  const now = Date.now();
  const state = createPaperState({ startingBalance: 100 });
  state.enabled = true;
  const item = market("BTCUSDT", 100, now);
  item.exchangeFilters.minNotional = 1000;
  const next = processPaperSnapshot(state, [item], [signal()], now);
  assert.equal(next.positions.length, 0);
});


test("spot paper mode blocks entries without a fresh valid Binance order book", () => {
  const now = Date.now();
  const cases = [
    (item) => { delete item.binanceBook; },
    (item) => { item.binanceBook.observedAt = now - 11 * 60 * 1000; },
    (item) => { item.binanceBook.bestAsk = item.binanceBook.bestBid; },
    (item) => { item.binanceBook.observedAt = now + 1000; }
  ];
  for (const mutate of cases) {
    const state = createPaperState({ startingBalance: 100 });
    state.enabled = true;
    const item = market("BTCUSDT", 100, now);
    mutate(item);
    const next = processPaperSnapshot(state, [item], [signal()], now);
    assert.equal(next.positions.length, 0);
    assert.equal(next.trades.length, 0);
  }
});


test("paper position processes every unseen candle and does not miss an earlier stop", () => {
  const now = Date.now();
  const state = createPaperState({ startingBalance: 100 });
  state.enabled = true;
  const opened = processPaperSnapshot(state, [market("BTCUSDT", 100, now)], [signal()], now);
  assert.equal(opened.positions.length, 1);
  const position = opened.positions[0];
  const firstCloseTime = position.lastCandleTime + 5 * 60 * 1000;
  const candles = [
    { openTime: firstCloseTime - 300000, closeTime: firstCloseTime, open: 100, high: 101, low: 99, close: 100, volume: 1 },
    { openTime: firstCloseTime, closeTime: firstCloseTime + 300000, open: 100, high: 100.5, low: position.stop - 0.01, close: position.stop - 0.005, volume: 1 },
    { openTime: firstCloseTime + 300000, closeTime: firstCloseTime + 600000, open: 99, high: 100, low: 98, close: 99, volume: 1 }
  ];
  const updated = processPaperSnapshot(
    opened,
    [{ ...market("BTCUSDT", 99, now + 1000), candles }],
    [],
    now + 1000
  );
  assert.equal(updated.positions.length, 0);
  assert.equal(updated.trades[0].status, "CLOSED");
  assert.equal(updated.trades[0].exitReason, "STOP_LOSS");
  assert.equal(updated.trades[0].closedAt != null, true);
  assert.equal(updated.lastProcessed.BTCUSDT, candles[2].closeTime);
});
