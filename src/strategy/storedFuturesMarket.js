const SUPPORTED_SYMBOLS = Object.freeze(["BTCUSDT", "ETHUSDT", "SOLUSDT", "WIFUSDT"]);
const FIVE_MINUTES = 300000;
const MAX_CANDLE_PAGE = 5000;
const MAX_FUNDING_PAGE = 1000;

function validOhlc(candle, source) {
  return candle && candle.timeframe === "5m" && candle.source === source &&
    [candle.openTime, candle.closeTime, candle.open, candle.high, candle.low, candle.close].every(Number.isFinite) &&
    candle.openTime >= 0 && candle.openTime % FIVE_MINUTES === 0 &&
    candle.closeTime === candle.openTime + FIVE_MINUTES - 1 &&
    [candle.open, candle.high, candle.low, candle.close].every((price) => price > 0) &&
    candle.high >= Math.max(candle.open, candle.close, candle.low) &&
    candle.low <= Math.min(candle.open, candle.close, candle.high);
}

async function loadPagedCandles({ symbol, endpoint, source, fromTime, toTime, limit, maxCandles, fetchImpl }) {
  const candles = [];
  let cursor = fromTime;
  while (cursor <= toTime && candles.length < maxCandles) {
    const query = new URLSearchParams({
      symbol, from: String(cursor), to: String(toTime), limit: String(limit)
    });
    const response = await fetchImpl(endpoint + "?" + query.toString(), {
      method: "GET", credentials: "same-origin", headers: { Accept: "application/json" }
    });
    if (!response?.ok) throw new Error("Stored Futures candle request failed (HTTP " + (response?.status ?? "unknown") + ").");
    const payload = await response.json();
    if (payload?.symbol !== symbol || payload?.timeframe !== "5m" ||
        payload?.source !== source || !Array.isArray(payload?.candles) ||
        payload.candles.length > limit ||
        payload.candles.some((item) => item.symbol !== symbol ||
          !validOhlc(item, source) || item.openTime < cursor || item.openTime > toTime)) {
      throw new Error("Stored Futures candle response failed validation for " + symbol + ".");
    }
    const page = payload.candles;
    for (let index = 1; index < page.length; index += 1) {
      if (page[index].openTime <= page[index - 1].openTime) {
        throw new Error("Duplicate or unordered Futures candles detected for " + symbol + ".");
      }
    }
    if (!page.length) break;
    candles.push(...page);
    cursor = page[page.length - 1].openTime + FIVE_MINUTES;
    if (page.length < limit) break;
  }
  if (candles.length >= maxCandles && cursor <= toTime) {
    throw new Error("Stored Futures candle history exceeds the configured limit for " + symbol + ".");
  }
  return candles;
}

async function loadPagedFunding({ symbol, fromTime, toTime, fetchImpl, maxFundingPerSymbol }) {
  const funding = [];
  let cursor = fromTime;
  while (cursor <= toTime && funding.length < maxFundingPerSymbol) {
    const query = new URLSearchParams({
      symbol, from: String(cursor), to: String(toTime), limit: String(MAX_FUNDING_PAGE)
    });
    const response = await fetchImpl("/api/paper/futures/funding?" + query.toString(), {
      method: "GET", credentials: "same-origin", headers: { Accept: "application/json" }
    });
    if (!response?.ok) throw new Error("Stored Futures funding request failed (HTTP " + (response?.status ?? "unknown") + ").");
    const payload = await response.json();
    if (payload?.symbol !== symbol || payload?.source !== "BINANCE_USDM_FUTURES" ||
        !Array.isArray(payload?.funding) || payload.funding.length > MAX_FUNDING_PAGE ||
        payload.funding.some((item) => item.symbol !== symbol ||
          item.source !== "BINANCE_USDM_FUTURES" ||
          ![item.fundingTime, item.fundingRate, item.markPrice].every(Number.isFinite) ||
          item.fundingTime < cursor || item.fundingTime > toTime ||
          Math.abs(item.fundingRate) > 0.05 || item.markPrice <= 0)) {
      throw new Error("Stored Futures funding response failed validation for " + symbol + ".");
    }
    for (let index = 1; index < payload.funding.length; index += 1) {
      if (payload.funding[index].fundingTime <= payload.funding[index - 1].fundingTime) {
        throw new Error("Duplicate or unordered Futures funding records detected for " + symbol + ".");
      }
    }
    if (!payload.funding.length) break;
    funding.push(...payload.funding);
    cursor = payload.funding[payload.funding.length - 1].fundingTime + 1;
    if (payload.funding.length < MAX_FUNDING_PAGE) break;
  }
  if (funding.length >= maxFundingPerSymbol && cursor <= toTime) {
    throw new Error("Stored Futures funding history exceeds the configured limit for " + symbol + ".");
  }
  return funding;
}

/**
 * Loads separate contract OHLC, mark-price OHLC and funding settlements.
 * Returns the exact data shape required by runFuturesPaperBacktest.
 */
export async function loadStoredFuturesMarketData({
  symbols = SUPPORTED_SYMBOLS,
  fromTime,
  toTime,
  pageLimit = MAX_CANDLE_PAGE,
  maxCandlesPerSymbol = 50000,
  maxFundingPerSymbol = 5000,
  fetchImpl = fetch
} = {}) {
  if (!Array.isArray(symbols) || !symbols.length ||
      new Set(symbols).size !== symbols.length ||
      symbols.some((symbol) => !SUPPORTED_SYMBOLS.includes(symbol)) ||
      !Number.isSafeInteger(fromTime) || !Number.isSafeInteger(toTime) ||
      fromTime < 0 || toTime <= fromTime ||
      !Number.isSafeInteger(pageLimit) || pageLimit < 1 || pageLimit > MAX_CANDLE_PAGE ||
      !Number.isSafeInteger(maxCandlesPerSymbol) || maxCandlesPerSymbol < 1 || maxCandlesPerSymbol > 50000 ||
      !Number.isSafeInteger(maxFundingPerSymbol) || maxFundingPerSymbol < 1 || maxFundingPerSymbol > 5000 ||
      typeof fetchImpl !== "function") {
    throw new Error("Invalid stored Binance USD-M Futures market data request.");
  }

  const entries = await Promise.all(symbols.map(async (symbol) => {
    const [candles, markCandles, funding] = await Promise.all([
      loadPagedCandles({
        symbol, endpoint: "/api/paper/futures/candles",
        source: "BINANCE_USDM_FUTURES", fromTime, toTime,
        limit: pageLimit, maxCandles: maxCandlesPerSymbol, fetchImpl
      }),
      loadPagedCandles({
        symbol, endpoint: "/api/paper/futures/mark-candles",
        source: "BINANCE_USDM_MARK_PRICE", fromTime, toTime,
        limit: pageLimit, maxCandles: maxCandlesPerSymbol, fetchImpl
      }),
      loadPagedFunding({ symbol, fromTime, toTime, fetchImpl, maxFundingPerSymbol })
    ]);
    return [symbol, { candles, markCandles, funding }];
  }));

  return {
    candlesBySymbol: Object.fromEntries(entries.map(([symbol, value]) => [symbol, value.candles])),
    markPriceCandlesBySymbol: Object.fromEntries(entries.map(([symbol, value]) => [symbol, value.markCandles])),
    derivativesBySymbol: Object.fromEntries(entries.map(([symbol, value]) => [symbol, { funding: value.funding }]))
  };
}

export { SUPPORTED_SYMBOLS as STORED_FUTURES_SYMBOLS, MAX_CANDLE_PAGE, MAX_FUNDING_PAGE };
