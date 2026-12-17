import test from "node:test";
import assert from "node:assert/strict";
import { createMarketCandleCollector } from "./marketCollector.js";

const NOW = 1_800_000_000_000;
const row = (openTime, closeTime, close = "101") => [
  openTime, "100", "102", "99", close, "12.5", closeTime,
  "0", 10, "0", "0", "0"
];

test("collector persists only valid closed Spot candles", async () => {
  const saved = [];
  const collector = createMarketCandleCollector({
    store: { async saveMarketCandles(candles) { saved.push(...candles); return candles.length; } },
    symbols: ["BTCUSDT"],
    now: () => NOW,
    fetchImpl: async () => ({
      ok: true,
      json: async () => [
        row(NOW - 600_000, NOW - 300_001),
        row(NOW - 300_000, NOW - 1),
        row(NOW, NOW + 299_999),
        row(NOW - 900_000, NOW - 600_001, "-1"),
        row(NOW - 1_200_000, NOW - 1_199_000)
      ]
    }),
    logger: { warn() {} }
  });
  const result = await collector.runOnce();
  assert.deepEqual({ fetched: result.fetched, saved: result.saved }, { fetched: 2, saved: 2 });
  assert.equal(saved.length, 2);
  assert.ok(saved.every((candle) => candle.timeframe === "5m" && candle.source === "BINANCE_SPOT"));
});

test("collector skips overlapping runs and recovers after a failed request", async () => {
  let release;
  let calls = 0;
  const pending = new Promise((resolve) => { release = resolve; });
  const collector = createMarketCandleCollector({
    store: { async saveMarketCandles(rows) { return rows.length; } },
    symbols: ["BTCUSDT"],
    now: () => NOW,
    fetchImpl: async () => {
      calls += 1;
      if (calls <= 2) { await pending; throw new Error("temporary outage"); }
      return { ok: true, json: async () => [] };
    },
    logger: { warn() {} }
  });
  const first = collector.runOnce();
  assert.deepEqual(await collector.runOnce(), { skipped: true, saved: 0 });
  release();
  assert.match((await first).error, /temporary outage/);
  const recovered = await collector.runOnce();
  assert.equal(recovered.error, undefined);
  assert.equal(calls, 3);
  collector.stop();
  assert.deepEqual(await collector.runOnce(), { skipped: true, saved: 0 });
});

test("collector rejects unsupported symbols and unsafe intervals", () => {
  const store = { async saveMarketCandles() { return 0; } };
  assert.throws(() => createMarketCandleCollector({ store, symbols: ["UNKNOWNUSDT"] }), /supported/);
  assert.throws(() => createMarketCandleCollector({ store, intervalMs: 1000 }), /at least 10 seconds/);
});

test("collector fails closed without persisting a partial multi-symbol batch", async () => {
  let saved = 0;
  const collector = createMarketCandleCollector({
    store: { async saveMarketCandles(candles) { saved += candles.length; return candles.length; } },
    symbols: ["BTCUSDT", "ETHUSDT"],
    now: () => NOW,
    fetchImpl: async (url) => {
      const symbol = new URL(url).searchParams.get("symbol");
      if (symbol === "ETHUSDT") throw new Error("symbol feed unavailable");
      return { ok: true, json: async () => [row(NOW - 600_000, NOW - 300_001)] };
    },
    logger: { warn() {} }
  });
  const result = await collector.runOnce();
  assert.match(result.error, /Binance public market data unavailable/);
  assert.equal(result.fetched, 0);
  assert.equal(saved, 0);
});
