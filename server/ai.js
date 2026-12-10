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
    price: market.price,
    trend1h: market.trend1h,
    trend4h: market.trend4h,
    indicators: market.timeframes
  };

  const prompt = [
    "You are a cautious crypto market analyst. This is an educational paper-trading dashboard.",
    "Analyze only the public market snapshot below. Do not claim certainty, do not invent news or data, and do not provide financial advice.",
    "Return concise Turkish commentary with these headings: Genel görünüm, Teknik sinyaller, Riskler, Sonuç.",
    "The conclusion must be one of LONG BIAS, SHORT BIAS, or WAIT. This is commentary only and cannot authorize or place a trade.",
    "Mention when indicators conflict or data is insufficient. Never describe leverage as safe.",
    "PUBLIC MARKET SNAPSHOT:",
    JSON.stringify(selected)
  ].join("\n\n");

  const interaction = await ai.interactions.create({ model, input: prompt });
  const text = extractText(interaction).trim();
  if (!text) throw new Error("Gemini returned an empty response.");
  return { model, commentary: text, generatedAt: new Date().toISOString() };
}