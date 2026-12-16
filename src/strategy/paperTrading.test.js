import test from "node:test";
import assert from "node:assert/strict";
import { createPaperState, getPaperMetrics, processPaperSnapshot, closePaperPosition } from "./paperTrading.js";

function market(symbol="BTCUSDT", price=100, time=Date.now()) {
  return { symbol, price, candles: [{ open: price, high: price, low: price, close: price, closeTime: time }] };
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
test("auto paper entry sizes risk at 0.5% and uses the configured 20x portfolio ceiling", () => {
  const now = Date.now();
  const state = createPaperState({ startingBalance:100 });
  state.enabled = true;
  const next = processPaperSnapshot(state, [market("BTCUSDT",100,now)], [signal()], now);
  assert.equal(next.positions.length, 1);
  assert.ok(next.positions[0].initialQty * Math.abs(100-next.positions[0].stop) <= 0.501);
  assert.ok(next.positions[0].initialQty * 100 <= 2000);
  assert.equal(next.settings.maxLeverage, 20);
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

test("portfolio exposure cannot exceed the configured global leverage cap", () => {
  const now=Date.now();
  const state=createPaperState({ startingBalance:100, riskPerTrade:0.5, maxLeverage:3 });
  state.enabled=true;
  const next=processPaperSnapshot(
    state,
    [market("BTCUSDT",100,now), market("ETHUSDT",100,now)],
    [signal("BTCUSDT","LONG"), signal("ETHUSDT","LONG")],
    now
  );
  const exposure=next.positions.reduce((sum,p)=>sum+p.remainingQty*p.entry,0);
  assert.ok(exposure <= 300.01);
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

test("completed stop is logged for immediate rescan but cannot re-enter on the same candle", () => {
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
  assert.equal(rescanned.positions.length, 1);
  assert.equal(rescanned.positions[0].side, "SHORT");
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
