import "dotenv/config";
import express from "express";
import helmet from "helmet";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getMarketSnapshot } from "./market.js";
import { requestMarketCommentary } from "./ai.js";
import { loadMarketIntelligence } from "../worker/marketIntelligence.js";
import { getBinanceReadOnlyAccount, hasValidAccountAccessToken, createAccountSession, isValidAccountSession } from "./binanceAccount.js";

const app = express();
const port = Number(process.env.PORT) || 3000;
const here = path.dirname(fileURLToPath(import.meta.url));
const aiRequestLog = new Map();

app.disable("x-powered-by");
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "32kb" }));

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
function accountSessionCookie(req) {
  const raw = req.headers.cookie || "";
  const pair = raw.split(";").map((part) => part.trim()).find((part) => part.startsWith("__Secure-binance_ro=") || part.startsWith("binance_ro="));
  if (!pair) return "";
  try { return decodeURIComponent(pair.slice(pair.indexOf("=") + 1)); }
  catch { return ""; }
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
  const session = accountSessionCookie(req);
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
    const snapshot = await getMarketSnapshot();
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

const server = app.listen(port, "0.0.0.0", () => {
  console.log("AI Trading Command Center listening on port " + port);
});

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    console.log(signal + " received; closing HTTP server.");
    server.close((error) => {
      if (error) {
        console.error("Graceful shutdown failed:", error);
        process.exitCode = 1;
      }
    });
  });
}
