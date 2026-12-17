import { MARKET_SYMBOLS, fetchPublicMarketJson } from "./market.js";

const FIVE_MINUTES = 5 * 60 * 1000;

function parseClosedCandles(rows, symbol, now) {
  if (!Array.isArray(rows)) throw new Error("Unexpected Binance Spot kline response for " + symbol);
  return rows.map((row) => ({
    symbol,
    timeframe: "5m",
    openTime: Number(row?.[0]),
    open: Number(row?.[1]),
    high: Number(row?.[2]),
    low: Number(row?.[3]),
    close: Number(row?.[4]),
    volume: Number(row?.[5]),
    closeTime: Number(row?.[6]),
    source: "BINANCE_SPOT"
  })).filter((candle) =>
    [candle.openTime, candle.open, candle.high, candle.low, candle.close, candle.volume, candle.closeTime].every(Number.isFinite) &&
    candle.openTime >= 0 &&
    candle.closeTime < now &&
    candle.closeTime >= candle.openTime &&
    candle.high >= candle.low &&
    [candle.open, candle.high, candle.low, candle.close].every((price) => price > 0) &&
    candle.volume >= 0 &&
    candle.openTime % FIVE_MINUTES === 0 &&
    candle.closeTime === candle.openTime + FIVE_MINUTES - 1
  );
}

export function createMarketCandleCollector({
  store,
  fetchImpl = fetch,
  symbols = MARKET_SYMBOLS,
  intervalMs = 60_000,
  now = Date.now,
  logger = console
}) {
  if (!store || typeof store.saveMarketCandles !== "function") {
    throw new Error("A paper store with saveMarketCandles is required.");
  }
  if (!Array.isArray(symbols) || !symbols.length || symbols.some((symbol) => !MARKET_SYMBOLS.includes(symbol))) {
    throw new Error("Collector symbols must be supported Binance Spot symbols.");
  }
  if (!Number.isFinite(intervalMs) || intervalMs < 10_000) {
    throw new Error("Collector interval must be at least 10 seconds.");
  }

  let timer = null;
  let running = false;
  let stopped = false;

  async function runOnce() {
    if (running || stopped) return { skipped: true, saved: 0 };
    running = true;
    try {
      const capturedAt = now();
      const batches = await Promise.all(symbols.map(async (symbol) => {
        const rows = await fetchPublicMarketJson(
          "/api/v3/klines",
          { symbol, interval: "5m", limit: 3 },
          fetchImpl
        );
        return parseClosedCandles(rows, symbol, capturedAt);
      }));
      const candles = batches.flat();
      const saved = candles.length ? await store.saveMarketCandles(candles) : 0;
      return { skipped: false, fetched: candles.length, saved };
    } catch (error) {
      logger.warn?.("Spot candle collection failed:", error?.message || error);
      return { skipped: false, fetched: 0, saved: 0, error: error?.message || "Collection failed" };
    } finally {
      running = false;
    }
  }

  function start() {
    if (timer || stopped) return stop;
    void runOnce();
    timer = setInterval(() => { void runOnce(); }, intervalMs);
    timer.unref?.();
    return stop;
  }

  function stop() {
    stopped = true;
    if (timer) clearInterval(timer);
    timer = null;
  }

  return { runOnce, start, stop };
}
