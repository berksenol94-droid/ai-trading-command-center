import express from "express";
import helmet from "helmet";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getMarketSnapshot } from "./market.js";
import { requestMarketCommentary } from "./ai.js";

const app = express();
const port = Number(process.env.PORT) || 3000;
const here = path.dirname(fileURLToPath(import.meta.url));

app.disable("x-powered-by");
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "32kb" }));

app.get("/api/health", (_req, res) => {
  res.json({
    status: "ok",
    mode: "PAPER_ONLY",
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
    timestamp: new Date().toISOString()
  });
});

app.get("/api/market", async (_req, res) => {
  try {
    const snapshot = await getMarketSnapshot();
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
  if (!["BTCUSDT", "ETHUSDT", "SOLUSDT"].includes(symbol)) {
    return res.status(400).json({ error: "UNSUPPORTED_SYMBOL" });
  }
  try {
    const snapshot = await getMarketSnapshot();
    const market = snapshot.symbols.find((item) => item.symbol === symbol);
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

app.listen(port, () => {
  console.log("AI Trading Command Center API listening on port " + port);
});