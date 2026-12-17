const finite = (value) => typeof value === "number" && Number.isFinite(value);
export const MARKET_REGIME_DEFAULTS = Object.freeze({ highVolatilityAtrPct: 1.25, lowVolatilityAtrPct: 0.25 });
/** Descriptive classifier using latest fully closed 1h/4h indicator snapshots. */
export function classifyMarketRegime(market, overrides = {}) {
  const options = { ...MARKET_REGIME_DEFAULTS, ...overrides };
  const oneHour = market?.timeframes?.["1h"], fourHour = market?.timeframes?.["4h"];
  const required = [oneHour?.price, oneHour?.atr14, oneHour?.ema20, oneHour?.ema50, fourHour?.ema20, fourHour?.ema50];
  if (!required.every(finite) || oneHour.price <= 0 || oneHour.atr14 < 0 || !(options.highVolatilityAtrPct > options.lowVolatilityAtrPct) || options.lowVolatilityAtrPct < 0) return { regime: "UNKNOWN", atrPct1h: null, trend1h: "UNKNOWN", trend4h: "UNKNOWN", reason: "REGIME_DATA_INCOMPLETE" };
  const atrPct1h = oneHour.atr14 / oneHour.price * 100;
  const trend = (frame) => frame.ema20 > frame.ema50 ? "UP" : frame.ema20 < frame.ema50 ? "DOWN" : "FLAT";
  const trend1h = trend(oneHour), trend4h = trend(fourHour);
  if (atrPct1h >= options.highVolatilityAtrPct) return { regime: "HIGH_VOLATILITY", atrPct1h, trend1h, trend4h, reason: "1H_ATR_ABOVE_HIGH_VOLATILITY_THRESHOLD" };
  if (atrPct1h <= options.lowVolatilityAtrPct) return { regime: "RANGE", atrPct1h, trend1h, trend4h, reason: "1H_ATR_BELOW_LOW_VOLATILITY_THRESHOLD" };
  if (trend1h === "UP" && trend4h === "UP") return { regime: "UPTREND", atrPct1h, trend1h, trend4h, reason: "1H_AND_4H_TRENDS_ALIGNED_UP" };
  if (trend1h === "DOWN" && trend4h === "DOWN") return { regime: "DOWNTREND", atrPct1h, trend1h, trend4h, reason: "1H_AND_4H_TRENDS_ALIGNED_DOWN" };
  return { regime: "RANGE", atrPct1h, trend1h, trend4h, reason: "NO_ALIGNED_1H_4H_TREND" };
}
