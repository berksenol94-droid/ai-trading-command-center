import test from "node:test";
import assert from "node:assert/strict";
import {
  estimateIsolatedLiquidationPrice,
  sizeFuturesPaperPosition,
  isFuturesDailyLossLimitReached
} from "./futuresRisk.js";

test("estimates isolated liquidation prices on the correct side for LONG and SHORT", () => {
  const long = estimateIsolatedLiquidationPrice({
    side: "LONG", entryPrice: 100, quantity: 1, leverage: 5
  });
  const short = estimateIsolatedLiquidationPrice({
    side: "SHORT", entryPrice: 100, quantity: 1, leverage: 5
  });
  assert.ok(long > 0 && long < 100);
  assert.ok(short > 100);
});

test("sizes virtual LONG and SHORT positions from stop risk and margin cap", () => {
  const long = sizeFuturesPaperPosition({
    side: "LONG", equity: 100, entryPrice: 100, stopPrice: 98,
    leverage: 5, maxLeverage: 5
  });
  const short = sizeFuturesPaperPosition({
    side: "SHORT", equity: 100, entryPrice: 100, stopPrice: 102,
    leverage: 5, maxLeverage: 5
  });
  for (const result of [long, short]) {
    assert.equal(result.accepted, true);
    assert.ok(result.estimatedLossAtStop <= result.riskBudget + 1e-8);
    assert.ok(result.initialMargin <= 100);
    assert.ok(result.notional <= 500);
  }
  assert.equal(long.side, "LONG");
  assert.equal(short.side, "SHORT");
});

test("rejects wrong-side stops, leverage over cap and stops beyond estimated liquidation", () => {
  assert.equal(sizeFuturesPaperPosition({
    side: "LONG", equity: 100, entryPrice: 100, stopPrice: 101,
    leverage: 2, maxLeverage: 5
  }).reason, "STOP_ON_WRONG_SIDE");

  assert.throws(() => sizeFuturesPaperPosition({
    side: "LONG", equity: 100, entryPrice: 100, stopPrice: 98,
    leverage: 10, maxLeverage: 5
  }), /Invalid Futures/);

  const liquidatedBeforeStop = sizeFuturesPaperPosition({
    side: "LONG", equity: 100, entryPrice: 100, stopPrice: 95,
    leverage: 100, maxLeverage: 125
  });
  assert.equal(liquidatedBeforeStop.accepted, false);
  assert.equal(liquidatedBeforeStop.reason, "STOP_AT_OR_BEYOND_ESTIMATED_LIQUIDATION");
});

test("daily loss guard locks at the configured equity drawdown", () => {
  assert.equal(isFuturesDailyLossLimitReached({
    startingEquity: 100, currentEquity: 98.5
  }), true);
  assert.equal(isFuturesDailyLossLimitReached({
    startingEquity: 100, currentEquity: 98.51
  }), false);
});
