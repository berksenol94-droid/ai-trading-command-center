import test from "node:test";
import assert from "node:assert/strict";
import { createPaperState } from "./paperTrading.js";
import { createPaperBackup, validatePaperBackup, readPaperBackupFile } from "./paperBackup.js";

test("paper backup round-trips a PAPER_ONLY state and always restores disabled", () => {
  const state = createPaperState();
  state.enabled = true;
  state.balance = 87.5;
  state.events.push({ id: "evt-1", type: "TEST", message: "paper event" });
  const backup = createPaperBackup(state);
  const restored = validatePaperBackup(backup);
  assert.equal(restored.mode, "PAPER_ONLY");
  assert.equal(restored.balance, 87.5);
  assert.equal(restored.enabled, false);
  assert.equal(restored.events.length, 1);
});

test("paper backup rejects unsupported mode and version", () => {
  const state = createPaperState();
  assert.throws(() => validatePaperBackup({ ...state, mode: "LIVE" }), /PAPER_ONLY/);
  assert.throws(() => validatePaperBackup({ ...state, version: 99 }), /sürümü/);
});

test("paper backup rejects short positions and incompatible risk settings", () => {
  const state = createPaperState();
  state.positions = [{ id: "p1", side: "SHORT", symbol: "BTCUSDT", entry: 100, remainingQty: 1 }];
  assert.throws(() => validatePaperBackup(state), /LONG-only/);
  assert.throws(() => validatePaperBackup({ ...createPaperState(), settings: { ...state.settings, maxLeverage: 2 } }), /güvenlik ayarları/);
});

test("paper backup rejects malformed balances and oversized collections", () => {
  const state = createPaperState();
  assert.throws(() => validatePaperBackup({ ...state, balance: -1 }), /bakiye/);
  assert.throws(() => validatePaperBackup({ ...state, positions: Array(3).fill({}) }), /sınırı/);
});

test("paper backup file reader parses valid JSON and rejects malformed JSON", async () => {
  const state = createPaperState();
  const file = { size: 20, text: async () => JSON.stringify(createPaperBackup(state)) };
  const restored = await readPaperBackupFile(file);
  assert.equal(restored.enabled, false);
  await assert.rejects(() => readPaperBackupFile({ size: 2, text: async () => "{" }), /JSON/);
});
