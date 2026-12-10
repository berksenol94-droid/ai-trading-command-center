import { getMarketSnapshot } from "../server/market.js";

const allowedSymbols = new Set(["BTCUSDT", "ETHUSDT", "SOLUSDT"]);
const aiRequestTimes = new Map();

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff"
    }
  });
}

function rateLimited(request) {
  const key = request.headers.get("cf-connecting-ip") || "unknown";
  const now = Date.now();
  const recent = (aiRequestTimes.get(key) || []).filter((time) => now - time < 60_000);
  if (recent.length >= 5) return true;
  recent.push(now);
  aiRequestTimes.set(key, recent);
  return false;
}

async function analyzeWithGemini(market, env) {
  if (!env.GEMINI_API_KEY) {
    const error = new Error("Gemini API anahtarı Cloudflare ortamına eklenmemiş.");
    error.status = 503;
    throw error;
  }

  const model = env.GEMINI_MODEL || "gemini-3.8-flash";
  const selected = {
    symbol: market.symbol,
    price: market.price,
    trend1h: market.trend1h,
    trend4h: market.trend4h,
    indicators: market.timeframes
  };
  const prompt = [
    "Sen temkinli bir kripto piyasa analistisin. Bu yalnızca eğitim amaçlı analiz ve kâğıt işlem panelidir.",
    "Yalnızca aşağıdaki herkese açık piyasa verisini yorumla. Kesinlik iddiasında bulunma, veri uydurma ve finansal tavsiye verme.",
    "Türkçe ve kısa olarak şu başlıkları kullan: Genel görünüm, Teknik sinyaller, Riskler, Sonuç.",
    "Sonuç LONG BIAS, SHORT BIAS veya WAIT seçeneklerinden biri olmalı. Bu yorum emir yetkisi vermez ve işlem yapamaz.",
    "Göstergeler çelişiyorsa veya veri yetersizse bunu açıkça belirt.",
    "PUBLIC MARKET SNAPSHOT:",
    JSON.stringify(selected)
  ].join("\\n\\n");

  const response = await fetch(
    "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": env.GEMINI_API_KEY
      },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.2, maxOutputTokens: 900 }
      })
    }
  );
  const payload = await response.json();
  if (!response.ok) {
    const message = payload?.error?.message || "Gemini API isteği başarısız.";
    const error = new Error(message);
    error.status = response.status === 429 ? 429 : 502;
    throw error;
  }
  const commentary = (payload?.candidates?.[0]?.content?.parts || [])
    .map((part) => part.text || "")
    .join("\\n")
    .trim();
  if (!commentary) throw new Error("Gemini boş yanıt döndürdü.");
  return { model, commentary, generatedAt: new Date().toISOString() };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/health") {
      return json({
        status: "ok",
        mode: "ANALYSIS_ONLY",
        geminiConfigured: Boolean(env.GEMINI_API_KEY),
        hosting: "CLOUDFLARE_WORKERS_FREE",
        timestamp: new Date().toISOString()
      });
    }

    if (url.pathname === "/api/market" && request.method === "GET") {
      try {
        const snapshot = await getMarketSnapshot({ force: url.searchParams.get("refresh") === "1" });
        return json(snapshot);
      } catch (error) {
        return json({
          error: "MARKET_DATA_UNAVAILABLE",
          message: error.message || "Binance public piyasa verisi alınamadı."
        }, 502);
      }
    }

    if (url.pathname === "/api/ai/analyze" && request.method === "POST") {
      if (rateLimited(request)) {
        return json({ error: "RATE_LIMITED", message: "AI analiz sınırına ulaşıldı. Bir dakika sonra tekrar dene." }, 429);
      }
      let body;
      try { body = await request.json(); }
      catch { return json({ error: "INVALID_JSON" }, 400); }
      const symbol = String(body?.symbol || "").toUpperCase();
      if (!allowedSymbols.has(symbol)) return json({ error: "UNSUPPORTED_SYMBOL" }, 400);
      try {
        const snapshot = await getMarketSnapshot();
        const market = snapshot.symbols.find((item) => item.symbol === symbol);
        if (!market) return json({ error: "MARKET_NOT_FOUND" }, 404);
        return json(await analyzeWithGemini(market, env));
      } catch (error) {
        return json({
          error: "AI_ANALYSIS_FAILED",
          message: error.message || "Gemini analizi başarısız."
        }, error.status || 502);
      }
    }

    return env.ASSETS.fetch(request);
  }
};
