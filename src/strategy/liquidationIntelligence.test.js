import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeForceOrderMessage,
  aggregateLiquidationClusters
} from "./liquidationIntelligence.js";

test("normalizes Binance forced SELL as a liquidated LONG", () => {
  const event = normalizeForceOrderMessage({
    e: "forceOrder", E: 1000,
    o: { s: "BTCUSDT", S: "SELL", X: "FILLED", ap: "60000", p: "59990", q: "0.2", z: "0.2", T: 1000 }
  });
  assert.equal(event.liquidatedSide, "LONG");
  assert.equal(event.notionalUsd, 12000);
});

test("ignores non-filled and unsupported events", () => {
  assert.equal(normalizeForceOrderMessage({ e: "forceOrder", o: { s: "BTCUSDT", S: "BUY", X: "PARTIALLY_FILLED", p: "1", q: "1" } }), null);
  assert.equal(normalizeForceOrderMessage({ e: "trade", o: {} }), null);
});

test("clusters only observed recent events and separates above/below current price", () => {
  const now = 10_000_000;
  const events = [
    { symbol: "BTCUSDT", timestamp: now - 1000, price: 10100, notionalUsd: 1000, liquidatedSide: "LONG" },
    { symbol: "BTCUSDT", timestamp: now - 2000, price: 10105, notionalUsd: 2000, liquidatedSide: "SHORT" },
    { symbol: "BTCUSDT", timestamp: now - 3000, price: 9900, notionalUsd: 500, liquidatedSide: "LONG" },
    { symbol: "ETHUSDT", timestamp: now - 1000, price: 10100, notionalUsd: 9000, liquidatedSide: "LONG" },
    { symbol: "BTCUSDT", timestamp: now - 25 * 60 * 60 * 1000, price: 10200, notionalUsd: 9000, liquidatedSide: "LONG" }
  ];
  const result = aggregateLiquidationClusters(events, "BTCUSDT", 10000, now);
  assert.equal(result.available, true);
  assert.equal(result.observedEvents, 3);
  assert.equal(result.clusters.length, 2);
  assert.equal(result.clusters.find((item) => item.classification === "ABOVE_PRICE").events, 2);
  assert.equal(result.clusters.find((item) => item.classification === "BELOW_PRICE").events, 1);
});

test("does not invent clusters when no observed events exist", () => {
  const result = aggregateLiquidationClusters([], "BTCUSDT", 100000, 1000);
  assert.equal(result.available, false);
  assert.deepEqual(result.clusters, []);
});
