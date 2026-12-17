const TIMEFRAMES = ["5m", "15m", "1h", "4h"];
const finite = (value) => typeof value === "number" && Number.isFinite(value);

function getFrame(market, timeframe) {
  const frame = market?.timeframes?.[timeframe];
  if (!frame) return null;
  const required = ["price", "ema20", "ema50", "rsi14", "atr14", "macd", "vwap24"];
  if (!required.every((key) => finite(frame[key]))) return null;
  if (frame.price <= 0 || frame.atr14 <= 0 || frame.rsi14 < 0 || frame.rsi14 > 100) return null;
  return frame;
}

function direction(frame) {
  if (frame.ema20 > frame.ema50) return 1;
  if (frame.ema20 < frame.ema50) return -1;
  return 0;
}

/**
 * Deterministic, experimental signal filter.
 * This is a research/paper-trading signal, not a probability or live order instruction.
 */
export function evaluateMarket(market, options = {}) {
  const threshold = options?.threshold ?? 65;
  const frames = Object.fromEntries(TIMEFRAMES.map((tf) => [tf, getFrame(market, tf)]));
  const missing = TIMEFRAMES.filter((tf) => !frames[tf]);
  if (missing.length) {
    return {
      symbol: market?.symbol ?? "UNKNOWN",
      decision: "WAIT",
      score: 0,
      reasons: ["Gerekli veya geçerli veri eksik: " + missing.join(", ")],
      invalidation: "Tüm zaman dilimlerinde geçerli kapanmış mum ve gösterge verisi bekleniyor.",
      tradePlan: null,
      status: "DATA_INCOMPLETE"
    };
  }

  const scoreParts = [];
  const add = (name, points) => scoreParts.push({ name, points });
  const d4 = direction(frames["4h"]);
  const d1 = direction(frames["1h"]);
  const d15 = direction(frames["15m"]);
  const d5 = direction(frames["5m"]);

  add("4h trend", d4 * 20);
  add("1h trend", d1 * 20);
  add("15m trend", d15 * 15);
  add("5m trend", d5 * 10);

  for (const tf of ["15m", "5m"]) {
    const frame = frames[tf];
    const side = direction(frame);
    if (side && frame.macd * side > 0) add(tf + " MACD momentum", side * (tf === "15m" ? 8 : 6));
    if (frame.price > frame.vwap24) add(tf + " VWAP", 6);
    else if (frame.price < frame.vwap24) add(tf + " VWAP", -6);
    const rsiPoints = side === 1 && frame.rsi14 >= 52 && frame.rsi14 <= 68 ? 5
      : side === -1 && frame.rsi14 >= 32 && frame.rsi14 <= 48 ? -5 : 0;
    add(tf + " RSI", rsiPoints);
  }

  const rawScore = scoreParts.reduce((sum, part) => sum + part.points, 0);
  const score = Math.max(-100, Math.min(100, rawScore));
  const longAligned = d4 === 1 && d1 === 1 && d15 === 1;
  const shortAligned = d4 === -1 && d1 === -1 && d15 === -1;
  const decision = score >= threshold && longAligned ? "LONG"
    : options.allowShort === true && score <= -threshold && shortAligned ? "SHORT" : "WAIT";

  const reasons = scoreParts.filter((part) => part.points !== 0)
    .map((part) => part.name + ": " + (part.points > 0 ? "+" : "") + part.points);
  if (!longAligned && !shortAligned) reasons.push("4h/1h/15m yönleri aynı tarafta teyit vermiyor.");
  if (decision === "WAIT") reasons.push("Eşik ve çoklu zaman dilimi teyidi birlikte sağlanmadı.");

  const entry = frames["5m"].price;
  const atrValue = frames["5m"].atr14;
  const stopDistance = atrValue * 1.25;
  const tradePlan = decision === "WAIT" ? null : {
    entry,
    stop: decision === "LONG" ? entry - stopDistance : entry + stopDistance,
    target1: decision === "LONG" ? entry + stopDistance * 1.5 : entry - stopDistance * 1.5,
    target2: decision === "LONG" ? entry + stopDistance * 2.5 : entry - stopDistance * 2.5,
    riskRewardTarget2: 2.5,
    note: "ATR tabanlı araştırma seviyesi; spread, komisyon, kayma ve borsa emir filtreleri doğrulanmadan işlem emri değildir."
  };

  return {
    symbol: market.symbol,
    decision,
    score,
    reasons,
    invalidation: decision === "LONG"
      ? "1h/4h yükseliş yapısı bozulursa veya 5m stop seviyesi görülürse senaryo geçersizdir."
      : decision === "SHORT"
        ? "1h/4h düşüş yapısı bozulursa veya 5m stop seviyesi görülürse senaryo geçersizdir."
        : "Yeni kapanmış mumlar ve çoklu zaman dilimi teyidi bekleniyor.",
    tradePlan,
    diagnostics: { threshold, scoreThresholdMet: score >= threshold, longTrendAligned: longAligned, shortTrendAligned: shortAligned },
    status: "EXPERIMENTAL_PAPER_SIGNAL",
    strategyVersion: "0.1.0"
  };
}

export { TIMEFRAMES };
