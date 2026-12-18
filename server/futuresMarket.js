export const FUTURES_MARKET_HOSTS = Object.freeze([
  "https://fapi.binance.com",
  "https://fapi1.binance.com",
  "https://fapi2.binance.com"
]);
export const FUTURES_SYMBOLS = Object.freeze(["BTCUSDT", "ETHUSDT", "SOLUSDT", "WIFUSDT"]);
export const FUTURES_TIMEFRAME = "5m";
export const FUTURES_CANDLE_MS = 300000;

export async function fetchPublicFuturesJson(path, params = {}, fetchImpl = fetch) {
  if (typeof path !== "string" || !path.startsWith("/fapi/v1/") ||
      !params || typeof params !== "object" || typeof fetchImpl !== "function") {
    throw new Error("Invalid Binance USD-M Futures public request.");
  }
  const failures = [];
  for (const host of FUTURES_MARKET_HOSTS) {
    const url = new URL(path, host);
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    }
    try {
      const response = await fetchImpl(url, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(10000)
      });
      if (!response.ok) throw new Error("HTTP " + response.status);
      return await response.json();
    } catch (error) {
      failures.push(host + ": " + (error?.message || "request failed"));
    }
  }
  throw new Error("Binance USD-M Futures public data unavailable (" + failures.join("; ") + ")");
}

export function parseClosedFuturesCandles(rows, symbol, now = Date.now()) {
  if (!FUTURES_SYMBOLS.includes(symbol) || !Array.isArray(rows) || !Number.isFinite(now)) {
    throw new Error("Invalid Binance USD-M Futures kline response.");
  }
  return rows.map((row) => ({
    symbol,
    timeframe: FUTURES_TIMEFRAME,
    openTime: Number(row?.[0]),
    open: Number(row?.[1]),
    high: Number(row?.[2]),
    low: Number(row?.[3]),
    close: Number(row?.[4]),
    volume: Number(row?.[5]),
    closeTime: Number(row?.[6]),
    quoteVolume: Number(row?.[7]),
    tradeCount: Number(row?.[8]),
    takerBuyBaseVolume: Number(row?.[9]),
    takerBuyQuoteVolume: Number(row?.[10]),
    source: "BINANCE_USDM_FUTURES"
  })).filter((candle) =>
    [candle.openTime, candle.open, candle.high, candle.low, candle.close, candle.volume,
      candle.closeTime, candle.quoteVolume, candle.tradeCount,
      candle.takerBuyBaseVolume, candle.takerBuyQuoteVolume].every(Number.isFinite) &&
    candle.openTime >= 0 && candle.closeTime < now &&
    candle.openTime % FUTURES_CANDLE_MS === 0 &&
    candle.closeTime === candle.openTime + FUTURES_CANDLE_MS - 1 &&
    [candle.open, candle.high, candle.low, candle.close].every((price) => price > 0) &&
    candle.high >= Math.max(candle.open, candle.close, candle.low) &&
    candle.low <= Math.min(candle.open, candle.close, candle.high) &&
    candle.volume >= 0 && candle.quoteVolume >= 0 &&
    Number.isInteger(candle.tradeCount) && candle.tradeCount >= 0 &&
    candle.takerBuyBaseVolume >= 0 && candle.takerBuyBaseVolume <= candle.volume &&
    candle.takerBuyQuoteVolume >= 0 && candle.takerBuyQuoteVolume <= candle.quoteVolume
  );
}

export function parseFuturesMarkPrice(payload, expectedSymbol, now = Date.now()) {
  const value = {
    symbol: payload?.symbol,
    markPrice: Number(payload?.markPrice),
    indexPrice: Number(payload?.indexPrice),
    lastFundingRate: Number(payload?.lastFundingRate),
    nextFundingTime: Number(payload?.nextFundingTime),
    observedAt: Number(payload?.time)
  };
  if (value.symbol !== expectedSymbol || !FUTURES_SYMBOLS.includes(expectedSymbol) ||
      ![value.markPrice, value.indexPrice, value.lastFundingRate, value.nextFundingTime, value.observedAt].every(Number.isFinite) ||
      value.markPrice <= 0 || value.indexPrice <= 0 || value.nextFundingTime < 0 ||
      value.observedAt < 0 || value.observedAt > now + 60000) {
    throw new Error("Invalid Binance USD-M Futures mark-price snapshot.");
  }
  return { ...value, source: "BINANCE_USDM_FUTURES" };
}

export function parseFuturesFundingRates(rows, expectedSymbol, now = Date.now()) {
  if (!FUTURES_SYMBOLS.includes(expectedSymbol) || !Array.isArray(rows) || !Number.isFinite(now)) {
    throw new Error("Invalid Binance USD-M Futures funding response.");
  }
  return rows.map((row) => ({
    symbol: row?.symbol,
    fundingTime: Number(row?.fundingTime),
    fundingRate: Number(row?.fundingRate),
    markPrice: Number(row?.markPrice),
    source: "BINANCE_USDM_FUTURES"
  })).filter((item) =>
    item.symbol === expectedSymbol &&
    Number.isFinite(item.fundingTime) && item.fundingTime >= 0 && item.fundingTime <= now &&
    Number.isFinite(item.fundingRate) && Math.abs(item.fundingRate) <= 0.05 &&
    Number.isFinite(item.markPrice) && item.markPrice > 0
  );
}

export function parseClosedFuturesMarkCandles(rows, symbol, now = Date.now()) {
  if (!FUTURES_SYMBOLS.includes(symbol) || !Array.isArray(rows) || !Number.isFinite(now)) {
    throw new Error("Invalid Binance USD-M Futures mark-price kline response.");
  }
  return rows.map((row) => ({
    symbol,
    timeframe: FUTURES_TIMEFRAME,
    openTime: Number(row?.[0]),
    open: Number(row?.[1]),
    high: Number(row?.[2]),
    low: Number(row?.[3]),
    close: Number(row?.[4]),
    closeTime: Number(row?.[6]),
    source: "BINANCE_USDM_MARK_PRICE"
  })).filter((candle) =>
    [candle.openTime, candle.open, candle.high, candle.low, candle.close, candle.closeTime].every(Number.isFinite) &&
    candle.openTime >= 0 && candle.closeTime < now &&
    candle.openTime % FUTURES_CANDLE_MS === 0 &&
    candle.closeTime === candle.openTime + FUTURES_CANDLE_MS - 1 &&
    [candle.open, candle.high, candle.low, candle.close].every((price) => price > 0) &&
    candle.high >= Math.max(candle.open, candle.close, candle.low) &&
    candle.low <= Math.min(candle.open, candle.close, candle.high)
  );
}


/**
 * Parse public USD-M exchangeInfo filters for paper-market quantity validation.
 * MARKET_LOT_SIZE is preferred because the simulator models market execution.
 */
export function parseFuturesExchangeFilters(payload, expectedSymbol) {
  const row = payload?.symbols?.find((item) => item?.symbol === expectedSymbol &&
    item?.contractType === "PERPETUAL" && item?.status === "TRADING");
  if (!FUTURES_SYMBOLS.includes(expectedSymbol) || !row || !Array.isArray(row.filters)) {
    throw new Error("Missing active Binance USD-M contract filters for " + expectedSymbol + ".");
  }
  const byType = Object.fromEntries(row.filters.map((item) => [item.filterType, item]));
  const quantity = byType.MARKET_LOT_SIZE?.stepSize && Number(byType.MARKET_LOT_SIZE.stepSize) > 0
    ? byType.MARKET_LOT_SIZE : byType.LOT_SIZE;
  const minNotional = Number(byType.MIN_NOTIONAL?.notional ?? byType.NOTIONAL?.minNotional);
  const priceTick = Number(byType.PRICE_FILTER?.tickSize);
  const result = {
    minQty: Number(quantity?.minQty),
    maxQty: Number(quantity?.maxQty),
    stepSize: Number(quantity?.stepSize),
    minNotional,
    tickSize: priceTick
  };
  if (!Object.values(result).every(Number.isFinite) ||
      result.minQty <= 0 || result.maxQty < result.minQty ||
      result.stepSize <= 0 || result.minNotional <= 0 || result.tickSize <= 0) {
    throw new Error("Invalid Binance USD-M exchange filters for " + expectedSymbol + ".");
  }
  return result;
}
