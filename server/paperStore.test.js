import test from "node:test";
import assert from "node:assert/strict";
import { createPaperSession, isValidPaperSession, getPaperSessionCookie, createPaperStore } from "./paperStore.js";

test("paper session is signed, expires and rejects tampering", () => {
  const now = 1_800_000_000_000;
  const session = createPaperSession("paper-secret", now);
  assert.equal(isValidPaperSession(session.value, "paper-secret", now), true);
  assert.equal(isValidPaperSession(session.value, "wrong-secret", now), false);
  assert.equal(isValidPaperSession(session.value + "x", "paper-secret", now), false);
  assert.equal(isValidPaperSession(session.value, "paper-secret", now + 8 * 60 * 60 * 1000), false);
  assert.equal(session.maxAge, 8 * 60 * 60);
});

test("paper session cookie parser respects production cookie name", () => {
  const value = "1800000900.signature";
  assert.equal(getPaperSessionCookie("paper_session=" + encodeURIComponent(value), false), value);
  assert.equal(getPaperSessionCookie("paper_session=" + encodeURIComponent(value), true), "");
  assert.equal(getPaperSessionCookie("__Secure-paper_session=" + encodeURIComponent(value), true), value);
});

test("paper store initializes schema once and persists only PAPER_ONLY state", async () => {
  const calls = [];
  const db = { async query(sql, params) {
    calls.push({ sql, params });
    if (sql.startsWith("INSERT INTO paper_state")) return { rows: [{ state: JSON.parse(params[0]), updated_at: "now" }], rowCount: 1 };
    if (sql.startsWith("SELECT state")) return { rows: [{ state: { mode: "PAPER_ONLY" }, updated_at: "now" }] };
    return { rows: [], rowCount: 1 };
  }};
  const store = createPaperStore(db);
  const state = { mode: "PAPER_ONLY", enabled: false, balance: 100 };
  const saved = await store.saveState(state);
  assert.equal(saved.state.mode, "PAPER_ONLY");
  assert.equal((await store.getState()).state.mode, "PAPER_ONLY");
  assert.equal(calls.filter((call) => call.sql.includes("CREATE TABLE")).length, 1);
  await assert.rejects(() => store.saveState({ mode: "LIVE" }), /PAPER_ONLY/);
});

test("paper event writes are idempotent and bounded", async () => {
  const inserts = [];
  const store = createPaperStore({ async query(sql, params) {
    if (sql.startsWith("INSERT INTO paper_events")) { inserts.push(params); return { rowCount: 1, rows: [] }; }
    return { rowCount: 0, rows: [] };
  }});
  const count = await store.appendEvents([
    { id: "evt-1", type: "OPEN", symbol: "BTCUSDT", timestamp: 1_800_000_000_000 },
    { id: "evt-1", type: "OPEN", symbol: "BTCUSDT" },
    { type: "INVALID" }
  ]);
  assert.equal(count, 2);
  assert.equal(inserts.length, 2);
});


test("paper snapshot saves state and events in one transaction", async () => {
  const calls = [];
  const client = {
    async query(sql) {
      calls.push(sql);
      if (sql.startsWith("INSERT INTO paper_state")) return { rows: [{ state: { mode: "PAPER_ONLY" }, updated_at: "now" }] };
      return { rows: [], rowCount: 1 };
    },
    release() { calls.push("RELEASE"); }
  };
  const pool = {
    async query(sql) { calls.push("SCHEMA"); return { rows: [] }; },
    async connect() { return client; }
  };
  const store = createPaperStore(pool);
  const saved = await store.saveSnapshot({
    mode: "PAPER_ONLY", positions: [], trades: [],
    events: [{ id: "evt-atomic", type: "OPEN", symbol: "BTCUSDT" }]
  });
  assert.equal(saved.state.mode, "PAPER_ONLY");
  assert.equal(calls[1], "BEGIN");
  assert.ok(calls.some((sql) => typeof sql === "string" && sql.startsWith("INSERT INTO paper_state")));
  assert.ok(calls.some((sql) => typeof sql === "string" && sql.startsWith("INSERT INTO paper_events")));
  assert.ok(calls.includes("COMMIT"));
  assert.ok(calls.includes("RELEASE"));
  assert.ok(!calls.includes("ROLLBACK"));
});

test("paper snapshot rolls back state when event persistence fails", async () => {
  const calls = [];
  const client = {
    async query(sql) {
      calls.push(sql);
      if (sql.startsWith("INSERT INTO paper_state")) return { rows: [{ state: { mode: "PAPER_ONLY" }, updated_at: "now" }] };
      if (sql.startsWith("INSERT INTO paper_events")) throw new Error("event write failed");
      return { rows: [], rowCount: 1 };
    },
    release() { calls.push("RELEASE"); }
  };
  const pool = {
    async query() { calls.push("SCHEMA"); return { rows: [] }; },
    async connect() { return client; }
  };
  const store = createPaperStore(pool);
  await assert.rejects(() => store.saveSnapshot({
    mode: "PAPER_ONLY", positions: [], trades: [],
    events: [{ id: "evt-fail", type: "OPEN" }]
  }), /event write failed/);
  assert.ok(calls.includes("BEGIN"));
  assert.ok(calls.includes("ROLLBACK"));
  assert.ok(!calls.includes("COMMIT"));
  assert.ok(calls.includes("RELEASE"));
});


test("paper event timestamp rejects out-of-range numeric dates without aborting snapshot", async () => {
  let eventParams;
  const client = {
    async query(sql, params) {
      if (sql.startsWith("INSERT INTO paper_events")) eventParams = params;
      if (sql.startsWith("INSERT INTO paper_state")) return { rows: [{ state: { mode: "PAPER_ONLY" }, updated_at: "now" }] };
      return { rows: [], rowCount: 1 };
    },
    release() {}
  };
  const pool = {
    async query() { return { rows: [] }; },
    async connect() { return client; }
  };
  const store = createPaperStore(pool);
  await store.saveSnapshot({
    mode: "PAPER_ONLY", positions: [], trades: [],
    events: [{ id: "evt-bad-time", type: "OPEN", timestamp: 1e100 }]
  });
  assert.equal(eventParams[4], null);
});


test("paper snapshot uses a transaction with a direct PostgreSQL client", async () => {
  const calls = [];
  const client = {
    async query(sql) {
      calls.push(sql);
      if (sql.startsWith("INSERT INTO paper_state")) return { rows: [{ state: { mode: "PAPER_ONLY" }, updated_at: "now" }] };
      return { rows: [], rowCount: 1 };
    }
  };
  const store = createPaperStore(client);
  await store.saveSnapshot({
    mode: "PAPER_ONLY", positions: [], trades: [],
    events: [{ id: "evt-direct-client", type: "OPEN" }]
  });
  assert.ok(calls.includes("BEGIN"));
  assert.ok(calls.includes("COMMIT"));
  assert.ok(!calls.includes("ROLLBACK"));
});

test("market candle storage validates Spot-only data and deduplicates repeated candles", async () => {
  const inserts = [];
  const store = createPaperStore({ async query(sql, params) {
    if (sql.startsWith("INSERT INTO market_candles")) {
      inserts.push(params);
      return { rowCount: inserts.length === 1 ? 1 : 0, rows: [] };
    }
    return { rowCount: 0, rows: [] };
  }});
  const candle = {
    symbol: "BTCUSDT", timeframe: "5m", openTime: 1_800_000_000_000,
    closeTime: 1_800_000_299_999, open: 100, high: 102, low: 99,
    close: 101, volume: 12.5, source: "BINANCE_SPOT"
  };
  assert.equal(await store.saveMarketCandles([candle]), 1);
  assert.equal(await store.saveMarketCandles([candle]), 0);
  assert.equal(inserts.length, 2);
  await assert.rejects(() => store.saveMarketCandles([{ ...candle, timeframe: "1m" }]), /Invalid Binance Spot candle/);
  await assert.rejects(() => store.saveMarketCandles([{ ...candle, source: "OTHER_EXCHANGE" }]), /Invalid Binance Spot candle/);
  await assert.rejects(() => store.saveMarketCandles([{ ...candle, closeTime: candle.openTime + 1000 }]), /Invalid Binance Spot candle/);
});

test("market candle batches roll back completely when a row insert fails", async () => {
  const calls = [];
  let inserts = 0;
  const client = {
    async query(sql) {
      calls.push(sql);
      if (sql.startsWith("INSERT INTO market_candles")) {
        inserts += 1;
        if (inserts === 2) throw new Error("candle insert failed");
        return { rowCount: 1, rows: [] };
      }
      return { rowCount: 0, rows: [] };
    },
    release() { calls.push("RELEASE"); }
  };
  const pool = {
    async query() { return { rowCount: 0, rows: [] }; },
    async connect() { return client; }
  };
  const store = createPaperStore(pool);
  const candle = {
    symbol: "BTCUSDT", timeframe: "5m", openTime: 1_800_000_000_000,
    closeTime: 1_800_000_299_999, open: 100, high: 102, low: 99,
    close: 101, volume: 12.5, source: "BINANCE_SPOT"
  };
  await assert.rejects(() => store.saveMarketCandles([candle, { ...candle, symbol: "ETHUSDT" }]), /candle insert failed/);
  assert.ok(calls.includes("BEGIN"));
  assert.ok(calls.includes("ROLLBACK"));
  assert.ok(!calls.includes("COMMIT"));
  assert.ok(calls.includes("RELEASE"));
});

test("market candle history query is bounded, ordered and normalized", async () => {
  let queryParams;
  const store = createPaperStore({ async query(sql, params) {
    if (sql.startsWith("SELECT symbol, timeframe, open_time")) {
      queryParams = params;
      return { rows: [{
        symbol: "BTCUSDT", timeframe: "5m", open_time: "1800000000000",
        close_time: "1800000299999", open: "100", high: "102", low: "99",
        close: "101", volume: "12.5", source: "BINANCE_SPOT"
      }] };
    }
    return { rows: [] };
  }});
  const candles = await store.getMarketCandles({
    symbol: "BTCUSDT", fromTime: 1_800_000_000_000,
    toTime: 1_800_001_000_000, limit: 250
  });
  assert.deepEqual(queryParams, ["BTCUSDT", 1_800_000_000_000, 1_800_001_000_000, 250]);
  assert.equal(candles[0].openTime, 1_800_000_000_000);
  assert.equal(candles[0].close, 101);
  assert.equal(candles[0].volume, 12.5);
  await assert.rejects(() => store.getMarketCandles({ symbol: "BTCUSDT", fromTime: 1, toTime: 2, limit: 5001 }), /Invalid market candle query/);
  await assert.rejects(() => store.getMarketCandles({ symbol: "BTCUSDT", fromTime: 2, toTime: 2 }), /Invalid market candle query/);
});
