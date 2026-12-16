import { createHmac, timingSafeEqual } from "node:crypto";

const BASE_URL = "https://fapi.binance.com";
const RECV_WINDOW = 5000;
const SESSION_TTL_SECONDS = 900;

function safeEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string" || !left || !right) return false;
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function hasValidAccountAccessToken(provided, expected) {
  return safeEqual(provided, expected);
}

export function getAccountSessionCookie(cookieHeader, isProduction = false) {
  if (typeof cookieHeader !== "string") return "";
  const expectedName = isProduction ? "__Secure-binance_ro=" : "binance_ro=";
  const pair = cookieHeader.split(";").map((part) => part.trim()).find((part) => part.startsWith(expectedName));
  if (!pair) return "";
  try {
    return decodeURIComponent(pair.slice(pair.indexOf("=") + 1));
  } catch {
    return "";
  }
}

export function createAccountSession(secret, now = Date.now()) {
  const expiresAt = Math.floor(now / 1000) + SESSION_TTL_SECONDS;
  const payload = String(expiresAt);
  const signature = createHmac("sha256", secret).update(payload).digest("hex");
  return { value: payload + "." + signature, maxAge: SESSION_TTL_SECONDS };
}

export function isValidAccountSession(cookieValue, secret, now = Date.now()) {
  if (typeof cookieValue !== "string" || !secret) return false;
  const [expiresAt, signature, extra] = cookieValue.split(".");
  if (!expiresAt || !signature || extra !== undefined || !/^\d+$/.test(expiresAt)) return false;
  const expiry = Number(expiresAt);
  if (!Number.isSafeInteger(expiry) || expiry <= Math.floor(now / 1000)) return false;
  const expected = createHmac("sha256", secret).update(expiresAt).digest("hex");
  return safeEqual(signature, expected);
}

export function signQuery(params, secret) {
  const query = new URLSearchParams(params).toString();
  const signature = createHmac("sha256", secret).update(query).digest("hex");
  return query + "&signature=" + signature;
}

async function signedGet(path, apiKey, apiSecret) {
  const timeResponse = await fetch(BASE_URL + "/fapi/v1/time", {
    signal: AbortSignal.timeout(8000)
  });
  if (!timeResponse.ok) throw new Error("Binance time sync failed (HTTP " + timeResponse.status + ").");
  const { serverTime } = await timeResponse.json();
  if (!Number.isFinite(Number(serverTime))) throw new Error("Binance returned invalid server time.");

  const params = {
    timestamp: String(Number(serverTime)),
    recvWindow: String(RECV_WINDOW)
  };
  const query = signQuery(params, apiSecret);
  const response = await fetch(BASE_URL + path + "?" + query, {
    method: "GET",
    headers: { "X-MBX-APIKEY": apiKey, "Accept": "application/json" },
    signal: AbortSignal.timeout(10000)
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const code = Number(payload?.code);
    const error = new Error(
      code === -2015 || code === -2014
        ? "Binance rejected the API key. Check its status, permissions and IP allowlist."
        : "Binance account request failed (HTTP " + response.status + ")."
    );
    error.statusCode = response.status >= 500 ? 502 : 400;
    throw error;
  }
  return payload;
}

function numberOrNull(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function normalizeFuturesAccount({ balances, positions }) {
  if (!Array.isArray(balances) || !Array.isArray(positions)) {
    throw new Error("Unexpected Binance account response.");
  }
  const usdt = balances.find((item) => item.asset === "USDT");
  return {
    asset: "USDT",
    walletBalance: numberOrNull(usdt?.balance),
    availableBalance: numberOrNull(usdt?.availableBalance),
    crossWalletBalance: numberOrNull(usdt?.crossWalletBalance),
    unrealizedProfit: numberOrNull(usdt?.crossUnPnl),
    positions: positions
      .filter((item) => item && typeof item.symbol === "string" && item.symbol.length > 0)
      .filter((item) => {
        const quantity = numberOrNull(item.positionAmt);
        return quantity !== null && quantity !== 0;
      })
      .map((item) => ({
        symbol: String(item.symbol || ""),
        side: Number(item.positionAmt) > 0 ? "LONG" : "SHORT",
        quantity: numberOrNull(item.positionAmt),
        entryPrice: numberOrNull(item.entryPrice),
        markPrice: numberOrNull(item.markPrice),
        unrealizedPnl: numberOrNull(item.unRealizedProfit),
        liquidationPrice: numberOrNull(item.liquidationPrice),
        leverage: numberOrNull(item.leverage),
        marginType: String(item.marginType || "")
      }))
  };
}

export async function getBinanceReadOnlyAccount(env = process.env) {
  const apiKey = env.BINANCE_API_KEY;
  const apiSecret = env.BINANCE_API_SECRET;
  if (!apiKey || !apiSecret) {
    const error = new Error("Binance read-only account credentials are not configured on the server.");
    error.statusCode = 503;
    throw error;
  }

  // These are USER_DATA GET endpoints only. No order, transfer or withdrawal method exists here.
  const [balances, positions] = await Promise.all([
    signedGet("/fapi/v3/balance", apiKey, apiSecret),
    signedGet("/fapi/v3/positionRisk", apiKey, apiSecret)
  ]);
  return {
    source: "Binance USDⓈ-M private account read-only",
    mode: "READ_ONLY",
    fetchedAt: new Date().toISOString(),
    account: normalizeFuturesAccount({ balances, positions }),
    permissionsRequired: ["Enable Reading"],
    liveOrdersEnabled: false
  };
}
