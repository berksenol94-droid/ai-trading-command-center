import { loadMarketIntelligence } from "./marketIntelligence.js";

const allowedSymbols = new Set(["BTCUSDT", "ETHUSDT", "SOLUSDT", "WIFUSDT"]);
const aiRequestTimes = new Map();
const intelligenceRequestTimes = new Map();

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

function rateLimited(request, bucket, limit) {
  const key = request.headers.get("cf-connecting-ip") || "unknown";
  const now = Date.now();
  const recent = (bucket.get(key) || []).filter((time) => now - time < 60_000);
  if (recent.length >= limit) return true;
  recent.push(now);
  bucket.set(key, recent);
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
    indicators: market.timeframes,
    marketIntelligence: market.marketIntelligence || null
  };
  const prompt = [
    "Sen temkinli bir kripto piyasa analistisin. Bu yalnızca eğitim amaçlı analiz ve kâğıt işlem panelidir.",
    "Yalnızca aşağıdaki herkese açık piyasa verisini yorumla. Kesinlik iddiasında bulunma, veri uydurma ve finansal tavsiye verme.",
    "Türkçe, başlıklı ve kanıta dayalı bir analiz yaz. Şu bölümleri mutlaka sırayla kullan:",
    "1) Piyasa rejimi ve ana yön: 4h ve 1h yönünü ayrı ayrı değerlendir; uyum veya çatışmayı belirt.",
    "2) Çoklu zaman dilimi: 4h, 1h, 15m ve 5m verilerinin her birinde EMA20/EMA50 ve RSI değerlerini yorumla.",
    "3) Momentum ve volatilite: MACD, RSI, ATR ve VWAP verilerinin desteklediği ve desteklemediği noktaları açıkla.",
    "4) Destek/direnç: Verilen seviyeleri mevcut fiyatla karşılaştır; veri yoksa seviye uydurma.",
    "5) İşlem senaryoları: LONG ve SHORT için ayrı ayrı hangi teyitlerin gerektiğini yaz. Teyit yoksa giriş önermeyip WAIT de.",
    "6) Riskler ve geçersizleşme: Hangi koşulda senaryonun bozulacağını belirt.",
    "7) Son karar: LONG BIAS, SHORT BIAS veya WAIT. Kararın arkasında en az 3 somut veri noktası göster.",
    "CoinGecko verisini borsalar arası genel piyasa bağlamı olarak kullan; Binance işlem fiyatı gibi gösterme.",
    "CoinMarketCap türev verisinde borsa adını kontrol et. Yalnızca isBinance true ise açık pozisyon ve funding değerlerini Binance verisi olarak tanımla.",
    "Crypto.com emir defteri yalnızca Crypto.com borsasına aittir; Binance derinliği veya Binance gerçekleşme spreadi gibi sunma.",
    "Piyasa istihbaratını ikincil teyit olarak kullan. Kaynak eksik, eski veya çelişkiliyse belirt; tek başına bu verilerle işlem yönü çıkarma.",
    "Eksik veya çelişkili veriyi açıkça belirt. Giriş, stop veya hedef fiyatı hesaplamak için yeterli veri yoksa sayı üretme.",
    "Bu yorum emir yetkisi vermez ve işlem yapamaz.",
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
        marketProviders: {
          coingeckoConfigured: Boolean(env.COINGECKO_DEMO_API_KEY),
          coinmarketcapConfigured: Boolean(env.COINMARKETCAP_API_KEY),
          cryptoComPublicData: true
        },
        hosting: "CLOUDFLARE_WORKERS_FREE",
        timestamp: new Date().toISOString()
      });
    }

    if (url.pathname === "/api/intelligence" && request.method === "GET") {
      if (rateLimited(request, intelligenceRequestTimes, 10)) {
        return json({ error: "INTELLIGENCE_RATE_LIMITED", message: "Piyasa istihbaratı yenileme sınırına ulaşıldı. Bir dakika sonra tekrar dene." }, 429);
      }
      try {
        const snapshot = await loadMarketIntelligence(env);
        return new Response(JSON.stringify(snapshot), {
          status: 200,
          headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "private, max-age=15",
            "x-content-type-options": "nosniff"
          }
        });
      } catch (error) {
        return json({
          error: "MARKET_INTELLIGENCE_UNAVAILABLE",
          message: error.message || "Public market intelligence could not be loaded."
        }, 502);
      }
    }

    if (url.pathname === "/api/market" && request.method === "GET") {
      return json({
        error: "BROWSER_MARKET_DATA",
        message: "Piyasa verileri güvenlik ve erişim nedeniyle tarayıcıdan Binance public API ile alınır."
      }, 410);
    }

    if (url.pathname === "/api/ai/analyze" && request.method === "POST") {
      if (rateLimited(request, aiRequestTimes, 5)) {
        return json({ error: "RATE_LIMITED", message: "AI analiz sınırına ulaşıldı. Bir dakika sonra tekrar dene." }, 429);
      }
      let body;
      try { body = await request.json(); }
      catch { return json({ error: "INVALID_JSON" }, 400); }
      const symbol = String(body?.symbol || "").toUpperCase();
      if (!allowedSymbols.has(symbol)) return json({ error: "UNSUPPORTED_SYMBOL" }, 400);
      try {
        const market = body?.market;
        if (!market || market.symbol !== symbol || !Number.isFinite(market.price) || !market.timeframes || typeof market.timeframes !== "object") {
          return json({ error: "INVALID_MARKET_SNAPSHOT", message: "Geçerli public piyasa verisi gönderilmedi." }, 400);
        }
        const marketIntelligence = body?.marketIntelligence;
        if (marketIntelligence && typeof marketIntelligence === "object" &&
            JSON.stringify(marketIntelligence).length <= 12000) {
          market.marketIntelligence = marketIntelligence;
        }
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
