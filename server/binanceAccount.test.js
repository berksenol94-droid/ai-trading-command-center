import test from "node:test";
import assert from "node:assert/strict";
import { hasValidAccountAccessToken, normalizeFuturesAccount, signQuery } from "./binanceAccount.js";

test("signQuery creates a SHA-256 HMAC signature", () => {
  const signed = signQuery({ timestamp: "123", recvWindow: "5000" }, "secret");
  assert.match(signed, /^timestamp=123&recvWindow=5000&signature=[a-f0-9]{64}$/);
});

test("account access token comparison rejects missing and mismatched tokens", () => {
  assert.equal(hasValidAccountAccessToken("correct", "correct"), true);
  assert.equal(hasValidAccountAccessToken("wrong", "correct"), false);
  assert.equal(hasValidAccountAccessToken("", "correct"), false);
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
