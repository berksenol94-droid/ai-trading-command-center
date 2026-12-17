import "dotenv/config";
import express from "express";
import helmet from "helmet";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getMarketSnapshot } from "./market.js";
import { requestMarketCommentary } from "./ai.js";
import { loadMarketIntelligence } from "../worker/marketIntelligence.js";
import { getBinanceReadOnlyAccount, hasValidAccountAccessToken, createAccountSession, isValidAccountSession, getAccountSessionCookie } from "./binanceAccount.js";
import { getConfiguredPaperStore, createPaperSession, isValidPaperSession, getPaperSessionCookie } from "./paperStore.js";
import { createFuturesMarketCollector } from "./futuresMarketCollector.js";
import { backfillFuturesMarketHistory } from "./futuresHistoryBackfill.js";
import { getFuturesMarketSnapshot } from "./futuresSnapshot.js";

const app = express();
const port = Number(process.env.PORT) || 3000;
const here = path.dirname(fileURLToPath(import.meta.url));
const aiRequestLog = new Map();

app.disable("x-powered-by");
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "256kb" }));

app.use("/api/ai", (req, res, next) => {
  const now = Date.now();
  const key = req.ip || "unknown";
  const recent = (aiRequestLog.get(key) || []).filter((time) => now - time < 60000);
  if (recent.length >= 5) {
    return res.status(429).json({ error: "RATE_LIMITED", message: "AI analysis limit reached. Try again in one minute." });
  }
  recent.push(now);
  aiRequestLog.set(key, recent);
  next();
});

app.get("/api/health", (_req, res) => {
  res.status(200).json({
    status: "ok",
    mode: "ANALYSIS_ONLY",
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
    paperPersistenceConfigured: Boolean(process.env.DATABASE_URL && process.env.PAPER_STORE_ACCESS_TOKEN),
    futuresMarketCollectorEnabled: process.env.FUTURES_MARKET_COLLECTOR_ENABLED === "true" && Boolean(process.env.DATABASE_URL),
    binanceReadOnlyAccountConfigured: Boolean(process.env.BINANCE_API_KEY && process.env.BINANCE_API_SECRET && process.env.BINANCE_ACCOUNT_ACCESS_TOKEN),
    marketProviders: {
      coingeckoConfigured: Boolean(process.env.COINGECKO_DEMO_API_KEY),
      coinmarketcapConfigured: Boolean(process.env.COINMARKETCAP_API_KEY),
      cryptoComPublicData: true
    },
    timestamp: new Date().toISOString()
  });
});

const accountLoginAttempts = new Map();
function isSameOriginAccountRequest(req) {
  const origin = req.get("origin");
  const host = req.get("host");
  if (!origin || !host) return false;
  try {
    const parsed = new URL(origin);
    if (parsed.host.toLowerCase() !== host.toLowerCase()) return false;
    return process.env.NODE_ENV !== "production" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}
function accountRateLimitExceeded(key, now) {
  const recent = (accountLoginAttempts.get(key) || []).filter((time) => now - time < 60000);
  if (recent.length >= 5) {
    accountLoginAttempts.set(key, recent);
    return true;
  }
  recent.push(now);
  accountLoginAttempts.set(key, recent);
  if (accountLoginAttempts.size > 10000) {
    for (const [entryKey, timestamps] of accountLoginAttempts) {
      if (!timestamps.some((time) => now - time < 60000)) accountLoginAttempts.delete(entryKey);
    }
  }
  return false;
}
app.post("/api/account/session", (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!isSameOriginAccountRequest(req)) {
    return res.status(403).json({ error: "ORIGIN_NOT_ALLOWED", message: "Account session requests must come from this dashboard origin." });
  }
  const now = Date.now();
  const key = req.ip || "unknown";
  if (accountRateLimitExceeded(key, now)) {
    return res.status(429).json({ error: "RATE_LIMITED", message: "Too many account login attempts. Try again in one minute." });
  }
  const expectedToken = process.env.BINANCE_ACCOUNT_ACCESS_TOKEN;
  const providedToken = typeof req.body?.accessToken === "string" ? req.body.accessToken : "";
  if (!expectedToken || !hasValidAccountAccessToken(providedToken, expectedToken)) {
    return res.status(401).json({ error: "UNAUTHORIZED", message: "Account access is not authorized." });
  }
  const session = createAccountSession(expectedToken);
  const cookieName = process.env.NODE_ENV === "production" ? "__Secure-binance_ro" : "binance_ro";
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  res.set("Set-Cookie", cookieName + "=" + encodeURIComponent(session.value) + "; HttpOnly; SameSite=Strict; Path=/api/account; Max-Age=" + session.maxAge + secure);
  res.status(200).json({ authenticated: true, expiresIn: session.maxAge });
});

app.delete("/api/account/session", (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!isSameOriginAccountRequest(req)) {
    return res.status(403).json({ error: "ORIGIN_NOT_ALLOWED", message: "Account session requests must come from this dashboard origin." });
  }
  const cookieName = process.env.NODE_ENV === "production" ? "__Secure-binance_ro" : "binance_ro";
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  res.set("Set-Cookie", cookieName + "=; HttpOnly; SameSite=Strict; Path=/api/account; Max-Age=0" + secure);
  res.status(200).json({ authenticated: false });
});

app.get("/api/account/binance", async (req, res) => {
  const session = getAccountSessionCookie(req.headers.cookie, process.env.NODE_ENV === "production");
  const expectedToken = process.env.BINANCE_ACCOUNT_ACCESS_TOKEN;
  res.set("Cache-Control", "no-store");
  if (!expectedToken || !isValidAccountSession(session, expectedToken)) {
    return res.status(401).json({ error: "UNAUTHORIZED", message: "Sign in to view private account data." });
  }
  try {
    const account = await getBinanceReadOnlyAccount(process.env);
    res.json(account);
  } catch (error) {
    res.status(error.statusCode || 502).json({
      error: "BINANCE_ACCOUNT_UNAVAILABLE",
      message: error.message || "Unable to retrieve Binance account data."
    });
  }
});


const paperLoginAttempts = new Map();
function isSameOriginPaperRequest(req) {
  const origin = req.get("origin");
  const host = req.get("host");
  if (!origin || !host) return false;
  try {
    const parsed = new URL(origin);
    return parsed.host.toLowerCase() === host.toLowerCase() &&
      (process.env.NODE_ENV !== "production" || parsed.protocol === "https:");
  } catch { return false; }
}
function isPaperSessionValid(req) {
  const secret = process.env.PAPER_STORE_ACCESS_TOKEN;
  const cookie = getPaperSessionCookie(req.headers.cookie, process.env.NODE_ENV === "production");
  return Boolean(secret && isValidPaperSession(cookie, secret));
}
app.post("/api/paper/session", (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!isSameOriginPaperRequest(req)) return res.status(403).json({ error: "ORIGIN_NOT_ALLOWED" });
  const key = req.ip || "unknown";
  const now = Date.now();
  const recent = (paperLoginAttempts.get(key) || []).filter((time) => now - time < 60000);
  if (recent.length >= 5) return res.status(429).json({ error: "RATE_LIMITED" });
  recent.push(now); paperLoginAttempts.set(key, recent);
  const expected = process.env.PAPER_STORE_ACCESS_TOKEN || "";
  const provided = typeof req.body?.accessToken === "string" ? req.body.accessToken : "";
  if (!hasValidAccountAccessToken(provided, expected)) return res.status(401).json({ error: "UNAUTHORIZED" });
  const session = createPaperSession(expected);
  const name = process.env.NODE_ENV === "production" ? "__Secure-paper_session" : "paper_session";
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  res.set("Set-Cookie", name + "=" + encodeURIComponent(session.value) + "; HttpOnly; SameSite=Strict; Path=/api/paper; Max-Age=" + session.maxAge + secure);
  return res.status(200).json({ authenticated: true, expiresIn: session.maxAge });
});
app.delete("/api/paper/session", (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!isSameOriginPaperRequest(req)) return res.status(403).json({ error: "ORIGIN_NOT_ALLOWED" });
  const name = process.env.NODE_ENV === "production" ? "__Secure-paper_session" : "paper_session";
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  res.set("Set-Cookie", name + "=; HttpOnly; SameSite=Strict; Path=/api/paper; Max-Age=0" + secure);
  return res.status(200).json({ authenticated: false });
});
app.get("/api/paper/state", async (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!isPaperSessionValid(req)) return res.status(401).json({ error: "UNAUTHORIZED" });
  try {
    const store = await getConfiguredPaperStore();
    if (!store) return res.status(503).json({ error: "PAPER_STORAGE_NOT_CONFIGURED" });
    const record = await store.getState();
    return res.json({ state: record?.state || null, updatedAt: record?.updated_at || null });
  } catch (error) {
    return res.status(503).json({ error: "PAPER_STORAGE_UNAVAILABLE", message: error.message || "Paper storage unavailable." });
  }
});
app.put("/api/paper/state", async (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!isSameOriginPaperRequest(req)) return res.status(403).json({ error: "ORIGIN_NOT_ALLOWED" });
  if (!isPaperSessionValid(req)) return res.status(401).json({ error: "UNAUTHORIZED" });
  try {
    const store = await getConfiguredPaperStore();
    if (!store) return res.status(503).json({ error: "PAPER_STORAGE_NOT_CONFIGURED" });
    const state = req.body?.state;
    if (!state || state.mode !== "PAPER_ONLY" || !Array.isArray(state.positions) || !Array.isArray(state.trades) || !Array.isArray(state.events)) {
      return res.status(400).json({ error: "INVALID_PAPER_STATE" });
    }
    const saved = await store.saveSnapshot(state);
    return res.json({ saved: true, updatedAt: saved?.updated_at || null });
  } catch (error) {
    return res.status(503).json({ error: "PAPER_STORAGE_UNAVAILABLE", message: error.message || "Paper storage unavailable." });
  }
});

app.get("/api/paper/candles", async (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!isPaperSessionValid(req)) return res.status(401).json({ error: "UNAUTHORIZED" });
  const symbol = String(req.query.symbol || "").toUpperCase();
  const fromTime = Number(req.query.from);
  const toTime = Number(req.query.to);
  const requestedLimit = req.query.limit === undefined ? 5000 : Number(req.query.limit);
  if (!["BTCUSDT", "ETHUSDT", "SOLUSDT", "WIFUSDT"].includes(symbol) ||
      !Number.isSafeInteger(fromTime) || !Number.isSafeInteger(toTime) ||
      !Number.isSafeInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 5000 ||
      fromTime < 0 || toTime <= fromTime) {
    return res.status(400).json({ error: "INVALID_CANDLE_QUERY" });
  }
  try {
    const store = await getConfiguredPaperStore();
    if (!store) return res.status(503).json({ error: "PAPER_STORAGE_NOT_CONFIGURED" });
    const candles = await store.getMarketCandles({ symbol, fromTime, toTime, limit: requestedLimit });
    return res.json({
      symbol,
      timeframe: "5m",
      source: "BINANCE_SPOT",
      count: candles.length,
      candles
    });
  } catch (error) {
    return res.status(503).json({
      error: "PAPER_STORAGE_UNAVAILABLE",
      message: error.message || "Paper candle history unavailable."
    });
  }
});

app.get("/api/paper/futures/candles", async (req, res) => {
  res.set("Cache-Control", "no-store");
  const symbol = String(req.query.symbol || "").toUpperCase();
  const fromTime = Number(req.query.from);
  const toTime = Number(req.query.to);
  const requestedLimit = req.query.limit === undefined ? 5000 : Number(req.query.limit);
  if (!["BTCUSDT", "ETHUSDT", "SOLUSDT", "WIFUSDT"].includes(symbol) ||
      !Number.isSafeInteger(fromTime) || !Number.isSafeInteger(toTime) ||
      !Number.isSafeInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 5000 ||
      fromTime < 0 || toTime <= fromTime) {
    return res.status(400).json({ error: "INVALID_FUTURES_CANDLE_QUERY" });
  }
  try {
    const store = await getConfiguredPaperStore();
    if (!store) return res.status(503).json({ error: "PAPER_STORAGE_NOT_CONFIGURED" });
    const candles = await store.getFuturesCandles({ symbol, fromTime, toTime, limit: requestedLimit });
    return res.json({
      symbol, timeframe: "5m", source: "BINANCE_USDM_FUTURES",
      count: candles.length, candles
    });
  } catch (error) {
    return res.status(503).json({
      error: "PAPER_STORAGE_UNAVAILABLE",
      message: error.message || "Futures candle history unavailable."
    });
  }
});

app.get("/api/paper/futures/mark-candles", async (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!isPaperSessionValid(req)) return res.status(401).json({ error: "UNAUTHORIZED" });
  const symbol = String(req.query.symbol || "").toUpperCase();
  const fromTime = Number(req.query.from);
  const toTime = Number(req.query.to);
  const requestedLimit = req.query.limit === undefined ? 5000 : Number(req.query.limit);
  if (!["BTCUSDT", "ETHUSDT", "SOLUSDT", "WIFUSDT"].includes(symbol) ||
      !Number.isSafeInteger(fromTime) || !Number.isSafeInteger(toTime) ||
      !Number.isSafeInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 5000 ||
      fromTime < 0 || toTime <= fromTime) {
    return res.status(400).json({ error: "INVALID_FUTURES_MARK_CANDLE_QUERY" });
  }
  try {
    const store = await getConfiguredPaperStore();
    if (!store) return res.status(503).json({ error: "PAPER_STORAGE_NOT_CONFIGURED" });
    const candles = await store.getFuturesMarkCandles({ symbol, fromTime, toTime, limit: requestedLimit });
    return res.json({
      symbol, timeframe: "5m", source: "BINANCE_USDM_MARK_PRICE",
      count: candles.length, candles
    });
  } catch (error) {
    return res.status(503).json({
      error: "PAPER_STORAGE_UNAVAILABLE",
      message: error.message || "Futures mark-price candle history unavailable."
    });
  }
});

app.get("/api/paper/futures/funding", async (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!isPaperSessionValid(req)) return res.status(401).json({ error: "UNAUTHORIZED" });
  const symbol = String(req.query.symbol || "").toUpperCase();
  const fromTime = Number(req.query.from);
  const toTime = Number(req.query.to);
  const requestedLimit = req.query.limit === undefined ? 1000 : Number(req.query.limit);
  if (!["BTCUSDT", "ETHUSDT", "SOLUSDT", "WIFUSDT"].includes(symbol) ||
      !Number.isSafeInteger(fromTime) || !Number.isSafeInteger(toTime) ||
      !Number.isSafeInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 1000 ||
      fromTime < 0 || toTime <= fromTime) {
    return res.status(400).json({ error: "INVALID_FUTURES_FUNDING_QUERY" });
  }
  try {
    const store = await getConfiguredPaperStore();
    if (!store) return res.status(503).json({ error: "PAPER_STORAGE_NOT_CONFIGURED" });
    const funding = await store.getFuturesFundingRates({ symbol, fromTime, toTime, limit: requestedLimit });
    return res.json({ symbol, source: "BINANCE_USDM_FUTURES", count: funding.length, funding });
  } catch (error) {
    return res.status(503).json({
      error: "PAPER_STORAGE_UNAVAILABLE",
      message: error.message || "Futures funding history unavailable."
    });
  }
});

app.get("/api/paper/futures/mark-prices", async (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!isPaperSessionValid(req)) return res.status(401).json({ error: "UNAUTHORIZED" });
  try {
    const store = await getConfiguredPaperStore();
    if (!store) return res.status(503).json({ error: "PAPER_STORAGE_NOT_CONFIGURED" });
    const markPrices = await store.getLatestFuturesMarkPrices();
    return res.json({ source: "BINANCE_USDM_FUTURES", count: markPrices.length, markPrices });
  } catch (error) {
    return res.status(503).json({
      error: "PAPER_STORAGE_UNAVAILABLE",
      message: error.message || "Futures mark-price history unavailable."
    });
  }
});

app.get("/api/intelligence", async (_req, res) => {
  try {
    const snapshot = await loadMarketIntelligence(process.env);
    res.set("Cache-Control", "private, max-age=15");
    res.json(snapshot);
  } catch (error) {
    res.status(502).json({
      error: "MARKET_INTELLIGENCE_UNAVAILABLE",
      message: error.message || "Unable to retrieve public market intelligence."
    });
  }
});

app.get("/api/futures/market", async (req, res) => {
  try {
    const snapshot = await getFuturesMarketSnapshot({ force: req.query.refresh === "1" });
    res.set("Cache-Control", "no-store");
    return res.json(snapshot);
  } catch (error) {
    return res.status(502).json({
      error: "FUTURES_MARKET_DATA_UNAVAILABLE",
      message: error.message || "Unable to retrieve Binance USD-M Futures market data."
    });
  }
});

app.get("/api/market", async (req, res) => {
  try {
    const snapshot = await getMarketSnapshot({ force: req.query.refresh === "1" });
    res.set("Cache-Control", "no-store");
    res.json(snapshot);
  } catch (error) {
    res.status(502).json({
      error: "MARKET_DATA_UNAVAILABLE",
      message: error.message || "Unable to retrieve public market data."
    });
  }
});

app.post("/api/ai/analyze", async (req, res) => {
  const symbol = String(req.body?.symbol || "").toUpperCase();
  if (!["BTCUSDT", "ETHUSDT", "SOLUSDT", "WIFUSDT"].includes(symbol)) {
    return res.status(400).json({ error: "UNSUPPORTED_SYMBOL" });
  }
  try {
    const snapshot = await getFuturesMarketSnapshot({ force: true });
    const market = snapshot.symbols.find((item) => item.symbol === symbol);
    try {
      const intelligence = await loadMarketIntelligence(process.env);
      market.marketIntelligence = intelligence.symbols?.[symbol] || null;
    } catch {
      market.marketIntelligence = null;
    }
    const result = await requestMarketCommentary(market);
    res.json(result);
  } catch (error) {
    res.status(error.statusCode || 502).json({
      error: "AI_ANALYSIS_FAILED",
      message: error.message || "Gemini analysis failed."
    });
  }
});

if (process.env.NODE_ENV === "production") {
  const dist = path.resolve(here, "../dist");
  app.use(express.static(dist));
  app.get("*splat", (_req, res) => res.sendFile(path.join(dist, "index.html")));
}

let stopFuturesMarketCollector = null;
let shuttingDown = false;
if (process.env.FUTURES_MARKET_COLLECTOR_ENABLED === "true" && process.env.DATABASE_URL) {
  getConfiguredPaperStore()
    .then(async (store) => {
      await store.initialize();
      if (shuttingDown) return;
      const backfillDays = Number(process.env.FUTURES_MARKET_BACKFILL_DAYS ?? 105);
      if (Number.isInteger(backfillDays) && backfillDays > 0) {
        try {
          const report = await backfillFuturesMarketHistory({ store, days: backfillDays });
          console.log("Binance USD-M Futures history backfill completed:", report.symbols);
        } catch (error) {
          console.error("Binance USD-M Futures history backfill incomplete:", error.message || error);
        }
      }
      if (shuttingDown) return;
      const collector = createFuturesMarketCollector({ store });
      stopFuturesMarketCollector = collector.start();
      console.log("Binance USD-M Futures 5m market collector enabled.");
    })
    .catch((error) => {
      console.error("Binance USD-M Futures market collector could not start:", error.message || error);
    });
}

const server = app.listen(port, "0.0.0.0", () => {
  console.log("AI Trading Command Center listening on port " + port);
});

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    console.log(signal + " received; closing HTTP server.");
    shuttingDown = true;
    stopFuturesMarketCollector?.();
    server.close((error) => {
      if (error) {
        console.error("Graceful shutdown failed:", error);
        process.exitCode = 1;
      }
    });
  });
}
