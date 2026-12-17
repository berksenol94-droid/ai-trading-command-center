import test from "node:test";
import assert from "node:assert/strict";
import { classifyMarketRegime } from "./marketRegime.js";
function market({ price = 100, atr = 0.6, oneHour = [110, 100], fourHour = [110, 100] } = {}) { return { timeframes: { "1h": { price, atr14: atr, ema20: oneHour[0], ema50: oneHour[1] }, "4h": { ema20: fourHour[0], ema50: fourHour[1] } } }; }
test("classifies aligned uptrend and downtrend", () => { assert.equal(classifyMarketRegime(market()).regime, "UPTREND"); assert.equal(classifyMarketRegime(market({ oneHour: [90,100], fourHour: [90,100] })).regime, "DOWNTREND"); });
test("classifies high volatility and low volatility range", () => { assert.equal(classifyMarketRegime(market({ atr: 1.25 })).regime, "HIGH_VOLATILITY"); assert.equal(classifyMarketRegime(market({ atr: 0.25 })).regime, "RANGE"); });
test("opposing trends are classified as range", () => { assert.equal(classifyMarketRegime(market({ oneHour: [110,100], fourHour: [90,100] })).regime, "RANGE"); });
test("missing or invalid data returns UNKNOWN", () => { assert.equal(classifyMarketRegime({ timeframes: {} }).regime, "UNKNOWN"); assert.equal(classifyMarketRegime(market({ price: 0 })).regime, "UNKNOWN"); });
