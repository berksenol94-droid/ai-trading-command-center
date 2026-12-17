import test from "node:test";
import assert from "node:assert/strict";
import { MARKET_DATA_HOSTS, MARKET_SYMBOLS, fetchPublicMarketJson } from "./market.js";

test("WIFUSDT is included in supported Binance Spot public markets", () => {
  assert.ok(MARKET_SYMBOLS.includes("WIFUSDT"));
  assert.equal(new Set(MARKET_SYMBOLS).size, MARKET_SYMBOLS.length);
});

test("public market data falls back to the standard Spot REST host", async () => {
  const requested = [];
  const result = await fetchPublicMarketJson("/api/v3/ping", {}, async (url) => {
    requested.push(url.origin);
    if (requested.length === 1) return { ok: false, status: 451 };
    return { ok: true, json: async () => ({ pong: true }) };
  });
  assert.deepEqual(requested, [...MARKET_DATA_HOSTS]);
  assert.deepEqual(result, { pong: true });
});

test("public market data fails closed when every unauthenticated host fails", async () => {
  await assert.rejects(
    fetchPublicMarketJson("/api/v3/ping", {}, async () => ({ ok: false, status: 503 })),
    /HTTP 503/
  );
});
