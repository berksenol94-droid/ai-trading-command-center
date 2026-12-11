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
test("auto paper entry sizes risk at 0.5% and respects leverage cap", () => {
  const now = Date.now();
  const state = createPaperState({ startingBalance:100 });
  state.enabled = true;
  const next = processPaperSnapshot(state, [market("BTCUSDT",100,now)], [signal()], now);
  assert.equal(next.positions.length, 1);
  assert.ok(next.positions[0].initialQty * Math.abs(100-next.positions[0].stop) <= 0.501);
  assert.ok(next.positions[0].initialQty * 100 <= 300);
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

test("portfolio exposure cannot exceed the global 3x leverage cap", () => {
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
