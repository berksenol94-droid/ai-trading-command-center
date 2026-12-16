import test from "node:test";
import assert from "node:assert/strict";
import { hasValidAccountAccessToken, normalizeFuturesAccount, signQuery, createAccountSession, isValidAccountSession, getAccountSessionCookie } from "./binanceAccount.js";

test("signQuery creates a SHA-256 HMAC signature", () => {
  const signed = signQuery({ timestamp: "123", recvWindow: "5000" }, "secret");
  assert.match(signed, /^timestamp=123&recvWindow=5000&signature=[a-f0-9]{64}$/);
});

test("account access token comparison rejects missing and mismatched tokens", () => {
  assert.equal(hasValidAccountAccessToken("correct", "correct"), true);
  assert.equal(hasValidAccountAccessToken("wrong", "correct"), false);
  assert.equal(hasValidAccountAccessToken("", "correct"), false);
});

test("production accepts only the Secure-prefixed session cookie", () => {
  const value = "1800000900.signature";
  assert.equal(getAccountSessionCookie("__Secure-binance_ro=" + encodeURIComponent(value), true), value);
  assert.equal(getAccountSessionCookie("binance_ro=" + encodeURIComponent(value), true), "");
  assert.equal(getAccountSessionCookie("binance_ro=" + encodeURIComponent(value), false), value);
  assert.equal(getAccountSessionCookie("__Secure-binance_ro=" + encodeURIComponent(value), false), "");
  assert.equal(getAccountSessionCookie(undefined, true), "");
});

test("normalizer returns only non-zero futures positions and safe account fields", () => {
  const result = normalizeFuturesAccount({
    balances: [{ asset: "USDT", balance: "100", availableBalance: "80", crossWalletBalance: "95", crossUnPnl: "2" }],
    positions: [
      { symbol: "BTCUSDT", positionAmt: "0.01", entryPrice: "60000", markPrice: "61000", unRealizedProfit: "10", liquidationPrice: "30000", leverage: "5", marginType: "cross" },
      { symbol: "ETHUSDT", positionAmt: "0", entryPrice: "0" }
    ]
  });
  assert.equal(result.walletBalance, 100);
  assert.equal(result.availableBalance, 80);
  assert.equal(result.positions.length, 1);
  assert.equal(result.positions[0].side, "LONG");
  assert.equal(result.positions[0].symbol, "BTCUSDT");
});

test("normalizer ignores malformed and zero-quantity position rows", () => {
  const result = normalizeFuturesAccount({
    balances: [],
    positions: [
      { symbol: "BTCUSDT", positionAmt: "0" },
      { symbol: "ETHUSDT", positionAmt: "not-a-number" },
      { symbol: "SOLUSDT" },
      { positionAmt: "2" },
      { symbol: "WIFUSDT", positionAmt: "-3" }
    ]
  });
  assert.equal(result.positions.length, 1);
  assert.equal(result.positions[0].symbol, "WIFUSDT");
  assert.equal(result.positions[0].side, "SHORT");
  assert.equal(result.positions[0].quantity, -3);
});

test("account session is signed, expires, and rejects tampering", () => {
  const now = 1_800_000_000_000;
  const session = createAccountSession("session-secret", now);
  assert.equal(isValidAccountSession(session.value, "session-secret", now), true);
  assert.equal(isValidAccountSession(session.value, "wrong-secret", now), false);
  assert.equal(isValidAccountSession(session.value + "x", "session-secret", now), false);
  assert.equal(isValidAccountSession(session.value, "session-secret", now + 16 * 60 * 1000), false);
  assert.equal(session.maxAge, 900);
});
