import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeMaintenanceMarginBrackets,
  selectMaintenanceMarginBracket,
  calculateMaintenanceMargin,
  estimateTieredLiquidationPrice
} from "./futuresMaintenanceMargin.js";

const tiers = [
  { notionalFloor: 0, notionalCap: 10_000, maintMarginRatio: 0.005, cum: 0 },
  { notionalFloor: 10_000, notionalCap: 50_000, maintMarginRatio: 0.01, cum: 50 },
  { notionalFloor: 50_000, notionalCap: 100_000, maintMarginRatio: 0.025, cum: 800 }
];

test("normalizes contiguous maintenance-margin tiers and selects by notional", () => {
  assert.equal(normalizeMaintenanceMarginBrackets(tiers).length, 3);
  assert.equal(selectMaintenanceMarginBracket(tiers, 9_999).maintMarginRatio, 0.005);
  assert.equal(selectMaintenanceMarginBracket(tiers, 10_000).maintMarginRatio, 0.01);
  assert.equal(selectMaintenanceMarginBracket(tiers, 50_000).maintMarginRatio, 0.025);
  assert.equal(selectMaintenanceMarginBracket(tiers, 100_000), null);
});

test("rejects incomplete, overlapping, gapped or invalid maintenance tiers", () => {
  assert.deepEqual(normalizeMaintenanceMarginBrackets([]), []);
  assert.deepEqual(normalizeMaintenanceMarginBrackets([{ ...tiers[0], notionalFloor: 1 }]), []);
  assert.deepEqual(normalizeMaintenanceMarginBrackets([
    tiers[0], { ...tiers[1], notionalFloor: 9_000 }
  ]), []);
  assert.deepEqual(normalizeMaintenanceMarginBrackets([
    tiers[0], { ...tiers[1], maintMarginRatio: 1 }
  ]), []);
});

test("calculates maintenance margin using Binance tier rate minus cumulative amount", () => {
  const tier = selectMaintenanceMarginBracket(tiers, 20_000);
  assert.equal(calculateMaintenanceMargin(20_000, tier), 150);
});

test("tiered liquidation estimates place LONG below and SHORT above entry", () => {
  const base = { remainingQty: 10, entryPrice: 100, isolatedWallet: 200 };
  const long = estimateTieredLiquidationPrice({ ...base, side: "LONG" }, tiers);
  const short = estimateTieredLiquidationPrice({ ...base, side: "SHORT" }, tiers);
  assert.ok(long > 0 && long < 100);
  assert.ok(short > 100);
});

test("tiered liquidation fails closed for malformed tiers and invalid positions", () => {
  assert.equal(estimateTieredLiquidationPrice({ side: "LONG", remainingQty: 1, entryPrice: 10, isolatedWallet: 1 }, []), null);
  assert.equal(estimateTieredLiquidationPrice({ side: "BOTH", remainingQty: 1, entryPrice: 10, isolatedWallet: 1 }, tiers), null);
  assert.equal(estimateTieredLiquidationPrice({ side: "LONG", remainingQty: 0, entryPrice: 10, isolatedWallet: 1 }, tiers), null);
});


test("rejects null, blank and boolean values in required maintenance bracket fields", () => {
  for (const malformed of [
    { ...tiers[0], notionalFloor: null },
    { ...tiers[0], notionalFloor: "   " },
    { ...tiers[0], notionalCap: false },
    { ...tiers[0], maintMarginRatio: true },
    { ...tiers[0], cum: "" },
    { ...tiers[0], cum: null }
  ]) {
    assert.deepEqual(normalizeMaintenanceMarginBrackets([malformed]), []);
  }
});

test("accepts Binance numeric-string bracket fields without coercing invalid types", () => {
  const normalized = normalizeMaintenanceMarginBrackets([
    { notionalFloor: "0", notionalCap: "10000", maintMarginRatio: "0.005", cum: "0" },
    { notionalFloor: "10000", notionalCap: null, maintMarginRatio: "0.01", cum: "50" }
  ]);
  assert.equal(normalized.length, 2);
  assert.equal(normalized[0].maintMarginRatio, 0.005);
  assert.equal(normalized[1].notionalCap, Infinity);
});


test("tiered liquidation rejects boolean, null and blank position inputs", () => {
  const base = { side: "LONG", remainingQty: 1, entryPrice: 100, isolatedWallet: 20 };
  for (const malformed of [
    { ...base, remainingQty: true },
    { ...base, entryPrice: false },
    { ...base, isolatedWallet: null },
    { ...base, isolatedWallet: "   " }
  ]) {
    assert.equal(estimateTieredLiquidationPrice(malformed, tiers), null);
  }
  assert.equal(estimateTieredLiquidationPrice(base, tiers, true), null);
  assert.equal(estimateTieredLiquidationPrice(base, tiers, null), null);
});

test("keeps open-ended final tier selectable after repeated normalization", () => {
  const openEnded = normalizeMaintenanceMarginBrackets([
    { notionalFloor: "0", notionalCap: "10000", maintMarginRatio: "0.005", cum: "0" },
    { notionalFloor: "10000", notionalCap: null, maintMarginRatio: "0.01", cum: "50" }
  ]);
  assert.equal(openEnded.length, 2);
  assert.equal(openEnded[1].notionalCap, Infinity);
  assert.equal(selectMaintenanceMarginBracket(openEnded, 20_000)?.maintMarginRatio, 0.01);
  assert.equal(normalizeMaintenanceMarginBrackets(openEnded).length, 2);
});

test("rejects maintenance tiers when the required cumulative deduction is missing", () => {
  const missingCum = [
    { notionalFloor: 0, notionalCap: 10_000, maintMarginRatio: 0.005 },
    { notionalFloor: 10_000, notionalCap: 50_000, maintMarginRatio: 0.01, cum: 50 }
  ];
  assert.deepEqual(normalizeMaintenanceMarginBrackets(missingCum), []);
  assert.equal(
    estimateTieredLiquidationPrice(
      { side: "LONG", remainingQty: 1, entryPrice: 100, isolatedWallet: 20 },
      missingCum
    ),
    null
  );
});
