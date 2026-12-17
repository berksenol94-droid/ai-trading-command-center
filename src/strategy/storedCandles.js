const SUPPORTED_SYMBOLS = Object.freeze(["BTCUSDT", "ETHUSDT", "SOLUSDT", "WIFUSDT"]);
const FIVE_MINUTES = 5 * 60 * 1000;
const MAX_PAGE_LIMIT = 5000;
const MAX_CANDLES_PER_SYMBOL = 50000;

function validCandle(candle) {
  return candle && candle.timeframe === "5m" &&
    [candle.openTime, candle.closeTime, candle.open, candle.high, candle.low, candle.close, candle.volume].every(Number.isFinite) &&
    candle.openTime >= 0 && candle.openTime % FIVE_MINUTES === 0 &&
    candle.closeTime === candle.openTime + FIVE_MINUTES - 1 &&
    [candle.open, candle.high, candle.low, candle.close].every((price) => price > 0) &&
    candle.high >= candle.low && candle.volume >= 0 &&
    candle.source === "BINANCE_SPOT";
}

/**
 * Load persisted, closed Binance Spot candles for historical research.
 * Pages through the authenticated API so multi-week backtests are not truncated
 * by the server's per-request limit. The result fits runBacktest({ candlesBySymbol }).
 */
export async function loadStoredSpotCandles({
  symbols = SUPPORTED_SYMBOLS,
  fromTime,
  toTime,
  limit = MAX_PAGE_LIMIT,
  maxCandlesPerSymbol = MAX_CANDLES_PER_SYMBOL,
  fetchImpl = fetch
} = {}) {
  if (!Array.isArray(symbols) || !symbols.length ||
      symbols.some((symbol) => !SUPPORTED_SYMBOLS.includes(symbol)) ||
      new Set(symbols).size !== symbols.length ||
      !Number.isSafeInteger(fromTime) || !Number.isSafeInteger(toTime) ||
      fromTime < 0 || toTime <= fromTime ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > MAX_PAGE_LIMIT ||
      !Number.isSafeInteger(maxCandlesPerSymbol) || maxCandlesPerSymbol < 1 ||
      maxCandlesPerSymbol > MAX_CANDLES_PER_SYMBOL ||
      typeof fetchImpl !== "function") {
    throw new Error("Invalid stored Spot candle request.");
  }

  const entries = await Promise.all(symbols.map(async (symbol) => {
    const candles = [];
    let cursor = fromTime;
    while (cursor <= toTime && candles.length < maxCandlesPerSymbol) {
      const query = new URLSearchParams({
        symbol,
        from: String(cursor),
        to: String(toTime),
        limit: String(limit)
      });
      const response = await fetchImpl("/api/paper/candles?" + query.toString(), {
        method: "GET",
        credentials: "same-origin",
        headers: { Accept: "application/json" }
      });
      if (!response?.ok) {
        const error = new Error("Stored Spot candle request failed (HTTP " + (response?.status ?? "unknown") + ").");
        error.status = response?.status ?? 0;
        throw error;
      }
      const payload = await response.json();
      if (payload?.symbol !== symbol || payload?.timeframe !== "5m" ||
          payload?.source !== "BINANCE_SPOT" || !Array.isArray(payload?.candles) ||
          payload.candles.length > limit ||
          payload.candles.some((candle) => candle.symbol !== symbol || !validCandle(candle) ||
            candle.openTime < cursor || candle.openTime > toTime)) {
        throw new Error("Stored Spot candle response failed validation for " + symbol + ".");
      }
      const page = [...payload.candles].sort((a, b) => a.openTime - b.openTime);
      for (let index = 1; index < page.length; index += 1) {
        if (page[index].openTime <= page[index - 1].openTime) {
          throw new Error("Duplicate or unordered stored Spot candle detected for " + symbol + ".");
        }
      }
      if (!page.length) break;
      candles.push(...page);
      cursor = page[page.length - 1].openTime + FIVE_MINUTES;
      if (page.length < limit) break;
    }
    if (candles.length >= maxCandlesPerSymbol && cursor <= toTime) {
      throw new Error("Stored Spot candle history exceeds the configured per-symbol limit for " + symbol + ".");
    }
    return [symbol, candles];
  }));
  return Object.fromEntries(entries);
}

export { SUPPORTED_SYMBOLS as STORED_SPOT_SYMBOLS, MAX_CANDLES_PER_SYMBOL, MAX_PAGE_LIMIT };
