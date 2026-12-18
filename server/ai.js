import { GoogleGenAI } from "@google/genai";

const DEFAULT_MODEL = "gemini-3.8-flash";

function extractText(interaction) {
  if (typeof interaction?.output_text === "string") return interaction.output_text;
  const outputs = interaction?.outputs ?? [];
  return outputs
    .flatMap((item) => item?.content ?? [])
    .filter((item) => item?.type === "text" && typeof item.text === "string")
    .map((item) => item.text)
    .join("\n");
}

export async function requestMarketCommentary(market) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    const error = new Error("GEMINI_API_KEY is not configured on the server.");
    error.statusCode = 503;
    throw error;
  }

  const model = process.env.GEMINI_MODEL || DEFAULT_MODEL;
  const ai = new GoogleGenAI({ apiKey });
  const selected = {
    symbol: market.symbol,
    marketType: "BINANCE_USDM_FUTURES",
    price: market.price,
    markPrice: market.markPrice,
    indexPrice: market.indexPrice,
    fundingRate: market.fundingRate,
    nextFundingTime: market.nextFundingTime,
    trend1h: market.trend1h,
    trend4h: market.trend4h,
    indicators: market.timeframes,
    marketIntelligence: market.marketIntelligence || null
  };

  const prompt = [
    "You are a cautious Binance USD-M Futures market analyst. This is a virtual paper-trading dashboard; no real orders are placed.",
    "Analyze only the public market snapshot below. Do not claim certainty, do not invent news or data, and do not provide financial advice.",
    "Write a structured, evidence-based Turkish analysis with these sections in order:",
    "1) Piyasa rejimi ve ana yön: assess 4h and 1h separately and state whether they agree.",
    "2) Çoklu zaman dilimi: interpret EMA20/EMA50 and RSI for 4h, 1h, 15m and 5m separately.",
    "3) Momentum ve volatilite: explain what MACD, RSI, ATR and VWAP do and do not support.",
    "4) Destek/direnç: compare supplied levels with current price; never invent missing levels.",
    "5) Futures senaryoları: LONG ve SHORT koşullarını ayrı ayrı değerlendir; giriş/stop/hedef için yeterli veri yoksa fiyat uydurma ve WAIT de.",
    "6) Riskler ve geçersizleşme: state what would invalidate each scenario.",
    "7) Son karar: choose LONG BIAS, SHORT BIAS or WAIT and cite at least three concrete data points.",
    "State missing or conflicting data explicitly. If there is insufficient data to calculate entry, stop or targets, do not invent prices.",
    "Treat markPrice as the mark-price reference for liquidation context, not as a guaranteed execution fill. Treat fundingRate as the current/published funding context and identify its sign.",
    "For CoinMarketCap derivatives, state the exchange name. Treat open interest and funding as Binance-specific only when isBinance is true; otherwise label the exchange.",
    "Crypto.com order-book data belongs to Crypto.com only. Never present it as Binance depth or as a Binance execution spread.",
    "Market intelligence is a secondary confirmation layer. If a source is missing, stale or contradictory, state that explicitly and do not infer a trade direction from it alone.",
    "This is commentary only and cannot authorize or place a trade. All strategies are simulated with virtual money. Never describe leverage as safe.",
    "PUBLIC MARKET SNAPSHOT:",
    JSON.stringify(selected)
  ].join("\n\n");

  const interaction = await ai.interactions.create({ model, input: prompt });
  const text = extractText(interaction).trim();
  if (!text) throw new Error("Gemini returned an empty response.");
  return { model, commentary: text, generatedAt: new Date().toISOString() };
}