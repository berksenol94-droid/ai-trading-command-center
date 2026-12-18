import test from "node:test";
import assert from "node:assert/strict";
import { createPaperSession, isValidPaperSession, getPaperSessionCookie, hasValidPaperAccessToken, createPaperStore } from "./paperStore.js";

test("paper session is signed, expires and rejects tampering", () => {
  const now = 1_800_000_000_000;
  const session = createPaperSession("paper-secret", now);
  assert.equal(isValidPaperSession(session.value, "paper-secret", now), true);
  assert.equal(isValidPaperSession(session.value, "wrong-secret", now), false);
  assert.equal(isValidPaperSession(session.value + "x", "paper-secret", now), false);
  assert.equal(isValidPaperSession(session.value, "paper-secret", now + 8 * 60 * 60 * 1000), false);
  assert.equal(session.maxAge, 8 * 60 * 60);
});


test("paper access token validation is independent and constant-time compared", () => {
  assert.equal(hasValidPaperAccessToken("paper-secret", "paper-secret"), true);
  assert.equal(hasValidPaperAccessToken("wrong-secret", "paper-secret"), false);
  assert.equal(hasValidPaperAccessToken("", "paper-secret"), false);
  assert.equal(hasValidPaperAccessToken("paper-secret", ""), false);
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
  const state = { version: 1, product: "BINANCE_USDM_FUTURES", mode: "PAPER_ONLY", marginMode: "ISOLATED", settings: { startingBalance: 100, leverage: 5, maxLeverage: 5 }, initialBalance: 100, freeBalance: 100, positions: [], trades: [], events: [], enabled: false };
  const saved = await store.saveState(state);
  assert.equal(saved.state.mode, "PAPER_ONLY");
  assert.equal((await store.getState()).state.mode, "PAPER_ONLY");
  assert.equal(calls.filter((call) => call.sql.includes("CREATE TABLE")).length, 1);
  await assert.rejects(() => store.saveState({ ...state, product: "BINANCE_SPOT" }), /BINANCE_USDM_FUTURES/);
  await assert.rejects(() => store.saveState({ ...state, settings: { leverage: 10, maxLeverage: 10 } }), /5x/);
  await assert.rejects(() => store.saveState({ ...state, positions: [{ side: "LONG", leverage: 10, marginMode: "ISOLATED" }] }), /5x/);
  await assert.rejects(() => store.saveState({ ...state, marginMode: "CROSSED" }), /ISOLATED/);
  await assert.rejects(() => store.saveState({ ...state, mode: "LIVE" }), /PAPER_ONLY/);
  await assert.rejects(() => store.saveState({ ...state, freeBalance: -0.01 }), /valid BINANCE_USDM_FUTURES/);
  await assert.rejects(() => store.saveState({ ...state, freeBalance: Number.NaN }), /valid BINANCE_USDM_FUTURES/);
  await assert.rejects(() => store.saveState({ ...state, freeBalance: null }), /valid BINANCE_USDM_FUTURES/);
  await assert.rejects(() => store.saveState({ ...state, initialBalance: 200 }), /valid BINANCE_USDM_FUTURES/);
  await assert.rejects(() => store.saveState({ ...state, positions: [{
    symbol: "BTCUSDT", side: "LONG", leverage: 5, marginMode: "ISOLATED",
    entryPrice: 100, remainingQty: 0, initialMargin: 10, isolatedWallet: 10
  }] }), /valid BINANCE_USDM_FUTURES/);
  await assert.rejects(() => store.saveState({ ...state, positions: [{
    symbol: "BTCUSDT", side: "SHORT", leverage: 5, marginMode: "ISOLATED",
    entryPrice: 100, remainingQty: 0.1, initialMargin: 10, isolatedWallet: -1
  }] }), /valid BINANCE_USDM_FUTURES/);
});

test("paper event writes are idempotent and bounded", async () => {
  const inserts = [];
  const persistedIds = new Set();
  const store = createPaperStore({ async query(sql, params) {
    if (sql.startsWith("INSERT INTO paper_events")) {
      inserts.push(params);
      const isNew = !persistedIds.has(params[0]);
      persistedIds.add(params[0]);
      return { rowCount: isNew ? 1 : 0, rows: [] };
    }
    return { rowCount: 0, rows: [] };
  }});
  const count = await store.appendEvents([
    { id: "evt-1", type: "OPEN", symbol: "BTCUSDT", timestamp: 1_800_000_000_000 },
    { id: "evt-1", type: "OPEN", symbol: "BTCUSDT" },
    { type: "INVALID" }
  ]);
  assert.equal(count, 1, "duplicate event IDs must not be counted as new inserts");
  assert.equal(inserts.length, 2, "both valid attempts should reach the database");
  assert.equal(persistedIds.size, 1, "only one event ID should be persisted");
});

test("paper event append processes only the newest 500 events", async () => {
  const insertedIds = [];
  const store = createPaperStore({ async query(sql, params) {
    if (sql.startsWith("INSERT INTO paper_events")) {
      insertedIds.push(params[0]);
      return { rowCount: 1, rows: [] };
    }
    return { rowCount: 0, rows: [] };
  }});
  const events = Array.from({ length: 501 }, (_, index) => ({
    id: "evt-" + index,
    type: "MARKET_UPDATE",
    symbol: "BTCUSDT"
  }));
  const count = await store.appendEvents(events);
  assert.equal(count, 500);
  assert.equal(insertedIds.length, 500);
  assert.equal(insertedIds[0], "evt-1", "the oldest event should be outside the bounded write window");
  assert.equal(insertedIds[499], "evt-500");
});


function validFuturesPaperState(events = []) {
  return {
    version: 1,
    product: "BINANCE_USDM_FUTURES",
    mode: "PAPER_ONLY",
    marginMode: "ISOLATED",
    settings: { startingBalance: 100, leverage: 5, maxLeverage: 5 },
    initialBalance: 100,
    freeBalance: 100,
    positions: [],
    trades: [],
    events
  };
}

test("Futures paper snapshot commits state and idempotent events atomically", async () => {
  const calls = [];
  const inserted = new Set();
  const client = {
    async query(sql, params) {
      calls.push(sql);
      if (sql.startsWith("INSERT INTO paper_state")) {
        return { rows: [{ state: JSON.parse(params[0]), updated_at: "now" }] };
      }
      if (sql.startsWith("INSERT INTO paper_events")) {
        const fresh = !inserted.has(params[0]);
        inserted.add(params[0]);
        return { rows: [], rowCount: fresh ? 1 : 0 };
      }
      return { rows: [], rowCount: 1 };
    },
    release() { calls.push("RELEASE"); }
  };
  const pool = {
    async query(sql) { calls.push("SCHEMA"); return { rows: [] }; },
    async connect() { return client; }
  };
  const store = createPaperStore(pool);
  const snapshot = validFuturesPaperState([
    { id: "evt-snapshot-1", type: "OPEN", symbol: "BTCUSDT", timestamp: 1e100 },
    { id: "evt-snapshot-1", type: "OPEN", symbol: "BTCUSDT" }
  ]);
  const saved = await store.saveSnapshot(snapshot);
  assert.equal(saved.state.product, "BINANCE_USDM_FUTURES");
  assert.equal(calls[1], "BEGIN");
  assert.ok(calls.some((sql) => typeof sql === "string" && sql.startsWith("INSERT INTO paper_state")));
  assert.equal(calls.filter((sql) => typeof sql === "string" && sql.startsWith("INSERT INTO paper_events")).length, 2);
  assert.ok(calls.includes("COMMIT"));
  assert.ok(calls.includes("RELEASE"));
  assert.ok(!calls.includes("ROLLBACK"));
});

test("Futures paper snapshot rolls back state if an event write fails", async () => {
  const calls = [];
  const client = {
    async query(sql) {
      calls.push(sql);
      if (sql.startsWith("INSERT INTO paper_state")) {
        return { rows: [{ state: validFuturesPaperState(), updated_at: "now" }] };
      }
      if (sql.startsWith("INSERT INTO paper_events")) throw new Error("event persistence failed");
      return { rows: [], rowCount: 1 };
    },
    release() { calls.push("RELEASE"); }
  };
  const pool = {
    async query() { calls.push("SCHEMA"); return { rows: [] }; },
    async connect() { return client; }
  };
  const store = createPaperStore(pool);
  await assert.rejects(
    () => store.saveSnapshot(validFuturesPaperState([{ id: "evt-fail", type: "OPEN" }])),
    /event persistence failed/
  );
  assert.ok(calls.includes("BEGIN"));
  assert.ok(calls.includes("ROLLBACK"));
  assert.ok(!calls.includes("COMMIT"));
  assert.ok(calls.includes("RELEASE"));
});
