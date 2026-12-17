import { calculateIndicators } from "./indicators.js";
import { FUTURES_SYMBOLS, fetchPublicFuturesJson, parseFuturesMarkPrice, parseClosedFuturesMarkCandles, parseFuturesFundingRates, parseFuturesExchangeFilters } from "./futuresMarket.js";

const TIMEFRAMES = Object.freeze(["5m", "15m", "1h", "4h", "1d"]);
const INTERVAL_MS = Object.freeze({
  "5m": 300000,
  "15m": 900000,
  "1h": 3600000,
  "4h": 14400000,
  "1d": 86400000
});
const cache = { value: null, expiresAt: 0, pending: null };

function parseClosedTimeframe(rows, symbol, timeframe, now) {
  if (!Array.isArray(rows)) throw new Error("Unexpected Binance USD-M Futures kline response.");
  const interval = INTERVAL_MS[timeframe];
  return rows.map((row) => ({
    symbol, timeframe,
    openTime: Number(row?.[0]),
    open: Number(row?.[1]), high: Number(row?.[2]),
    low: Number(row?.[3]), close: Number(row?.[4]),
    volume: Number(row?.[5]), closeTime: Number(row?.[6]),
    quoteVolume: Number(row?.[7]), tradeCount: Number(row?.[8]),
    takerBuyBaseVolume: Number(row?.[9]), takerBuyQuoteVolume: Number(row?.[10]),
    source: "BINANCE_USDM_FUTURES"
  })).filter((item) =>
    [item.openTime, item.open, item.high, item.low, item.close, item.volume,
      item.closeTime, item.quoteVolume, item.tradeCount,
      item.takerBuyBaseVolume, item.takerBuyQuoteVolume].every(Number.isFinite) &&
    item.openTime >= 0 && item.openTime % interval === 0 &&
    item.closeTime === item.openTime + interval - 1 && item.closeTime < now &&
    [item.open, item.high, item.low, item.close].every((price) => price > 0) &&
    item.high >= Math.max(item.open, item.close, item.low) &&
    item.low <= Math.min(item.open, item.close, item.high) &&
    item.volume >= 0 && item.quoteVolume >= 0 &&
    Number.isInteger(item.tradeCount) && item.tradeCount >= 0 &&
    item.takerBuyBaseVolume >= 0 && item.takerBuyBaseVolume <= item.volume &&
    item.takerBuyQuoteVolume >= 0 && item.takerBuyQuoteVolume <= item.quoteVolume
  );
}

export async function buildFuturesMarketSnapshot({ fetchImpl = fetch, now = Date.now } = {}) {
  const capturedAt = now();
  const exchangeInfo = await fetchPublicFuturesJson("/fapi/v1/exchangeInfo", {}, fetchImpl);
  const filtersBySymbol = Object.fromEntries(FUTURES_SYMBOLS.map((symbol) => [
    symbol, parseFuturesExchangeFilters(exchangeInfo, symbol)
  ]));
  const markets = await Promise.all(FUTURES_SYMBOLS.map(async (symbol) => {
    const [frameResults, markPayload, markKlineRows, fundingRows] = await Promise.all([
      Promise.all(TIMEFRAMES.map(async (timeframe) => {
        const rows = await fetchPublicFuturesJson("/fapi/v1/klines", {
          symbol, interval: timeframe, limit: 160
        }, fetchImpl);
        const candles = parseClosedTimeframe(rows, symbol, timeframe, capturedAt);
        if (candles.length < 55) {
          throw new Error("Insufficient closed Futures candles for " + symbol + " " + timeframe);
        }
        return [timeframe, { candles, indicators: calculateIndicators(candles) }];
      })),
      fetchPublicFuturesJson("/fapi/v1/premiumIndex", { symbol }, fetchImpl),
      fetchPublicFuturesJson("/fapi/v1/markPriceKlines", { symbol, interval: "5m", limit: 60 }, fetchImpl),
      fetchPublicFuturesJson("/fapi/v1/fundingRate", { symbol, limit: 1000 }, fetchImpl)
    ]);
    const frames = Object.fromEntries(frameResults);
    const mark = parseFuturesMarkPrice(markPayload, symbol, capturedAt);
    const markCandles = parseClosedFuturesMarkCandles(markKlineRows, symbol, capturedAt);
    const funding = parseFuturesFundingRates(fundingRows, symbol, capturedAt);
    const trend = (frame) => {
      const { ema20, ema50 } = frame.indicators;
      if (ema20 === null || ema50 === null) return "UNKNOWN";
      return ema20 > ema50 ? "UP" : ema20 < ema50 ? "DOWN" : "FLAT";
    };
    return {
      symbol,
      filters: filtersBySymbol[symbol],
      price: mark.markPrice,
      markPrice: mark.markPrice,
      markObservedAt: mark.observedAt,
      indexPrice: mark.indexPrice,
      markCandles,
      funding,
      fundingRate: mark.lastFundingRate,
      nextFundingTime: mark.nextFundingTime,
      trend1h: trend(frames["1h"]),
      trend4h: trend(frames["4h"]),
      indicators: frames["15m"].indicators,
      candles: frames["5m"].candles.slice(-60),
      dailyCandles: frames["1d"].candles.slice(-60),
      timeframes: Object.fromEntries(TIMEFRAMES.map((timeframe) => [
        timeframe, frames[timeframe].indicators
      ]))
    };
  }));
  return {
    market: "BINANCE_USDM_FUTURES",
    source: "Binance USDⓈ-M Futures public market data (closed candles)",
    fetchedAt: new Date(capturedAt).toISOString(),
    symbols: markets,
    safety: { mode: "PAPER_ONLY", privateAccountData: false, realOrdersEnabled: false }
  };
}

export async function getFuturesMarketSnapshot({ force = false, fetchImpl = fetch, now = Date.now } = {}) {
  if (!force && cache.value && now() < cache.expiresAt) return cache.value;
  if (cache.pending) return cache.pending;
  cache.pending = buildFuturesMarketSnapshot({ fetchImpl, now });
  try {
    cache.value = await cache.pending;
    cache.expiresAt = now() + 15000;
    return cache.value;
  } finally {
    cache.pending = null;
  }
}

export { parseClosedTimeframe };
