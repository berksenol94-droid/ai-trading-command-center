import test from "node:test";
import assert from "node:assert/strict";
import { MARKET_SYMBOLS } from "./market.js";

test("WIFUSDT is included in supported Binance USDⓈ-M public markets", () => {
  assert.ok(MARKET_SYMBOLS.includes("WIFUSDT"));
  assert.equal(new Set(MARKET_SYMBOLS).size, MARKET_SYMBOLS.length);
});
