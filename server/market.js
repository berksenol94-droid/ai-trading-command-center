import { calculateIndicators } from "./indicators.js";

// Binance documents this no-auth host specifically for public market-data requests.
const BASE_URL = "https://data-api.binance.vision";
export const MARKET_SYMBOLS = Object.freeze(["BTCUSDT", "ETHUSDT", "SOLUSDT", "WIFUSDT"]);
const SYMBOLS = MARKET_SYMBOLS;
const TIMEFRAMES = ["5m", "15m", "1h", "4h"];
const cache = { value: null, expiresAt: 0, pending: null };

async function fetchCandles(symbol, interval) {
  const url = new URL("/api/v3/klines", BASE_URL);
  url.searchParams.set("symbol", symbol);
  url.searchParams.set("interval", interval);
  url.searchParams.set("limit", "160");
  const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error("Binance market data returned HTTP " + response.status);
  const rows = await response.json();
  if (!Array.isArray(rows)) throw new Error("Unexpected candle response");
  const now = Date.now();
  return rows.map((row) => ({
    openTime: Number(row[0]), open: Number(row[1]), high: Number(row[2]),
    low: Number(row[3]), close: Number(row[4]), volume: Number(row[5]), closeTime: Number(row[6])
  })).filter((candle) =>
    Object.values(candle).every(Number.isFinite) &&
    candle.open > 0 && candle.high > 0 && candle.low > 0 && candle.close > 0 &&
    candle.high >= candle.low && candle.closeTime < now
  );
}

async function buildSnapshot() {
  const jobs = SYMBOLS.flatMap((symbol) =>
    TIMEFRAMES.map(async (timeframe) => ({ symbol, timeframe, candles: await fetchCandles(symbol, timeframe) }))
  );
  const results = await Promise.all(jobs);
  const grouped = {};
  for (const item of results) {
    if (item.candles.length < 55) throw new Error("Insufficient closed candles for " + item.symbol + " " + item.timeframe);
    grouped[item.symbol] ??= {};
    grouped[item.symbol][item.timeframe] = {
      indicators: calculateIndicators(item.candles),
      candles: item.candles.slice(-60)
    };
  }

  const markets = SYMBOLS.map((symbol) => {
    const frames = grouped[symbol];
    const five = frames["5m"];
    const fifteen = frames["15m"];
    const oneHour = frames["1h"];
    const fourHour = frames["4h"];
    const trend = (frame) => {
      const { ema20, ema50 } = frame.indicators;
      if (ema20 === null || ema50 === null) return "UNKNOWN";
      return ema20 > ema50 ? "UP" : ema20 < ema50 ? "DOWN" : "FLAT";
    };
    return {
      symbol,
      price: five.indicators.price,
      trend1h: trend(oneHour),
      trend4h: trend(fourHour),
      indicators: fifteen.indicators,
      candles: five.candles,
      timeframes: {
        "5m": five.indicators,
        "15m": fifteen.indicators,
        "1h": oneHour.indicators,
        "4h": fourHour.indicators
      }
    };
  });
  return {
    source: "Binance Spot public market data (closed candles)",
    fetchedAt: new Date().toISOString(),
    symbols: markets,
    safety: { mode: "PAPER_ONLY", privateAccountData: false, realOrdersEnabled: false }
  };
}

export async function getMarketSnapshot({ force = false } = {}) {
  if (!force && cache.value && Date.now() < cache.expiresAt) return cache.value;
  if (cache.pending) return cache.pending;
  cache.pending = buildSnapshot();
  try {
    cache.value = await cache.pending;
    cache.expiresAt = Date.now() + 15000;
    return cache.value;
  } finally {
    cache.pending = null;
  }
}