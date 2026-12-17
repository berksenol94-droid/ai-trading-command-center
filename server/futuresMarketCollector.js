import {
  FUTURES_SYMBOLS,
  fetchPublicFuturesJson,
  parseClosedFuturesCandles,
  parseClosedFuturesMarkCandles,
  parseFuturesMarkPrice,
  parseFuturesFundingRates
} from "./futuresMarket.js";

const FUNDING_LOOKBACK_MS = 8 * 60 * 60 * 1000;

export function createFuturesMarketCollector({
  store,
  fetchImpl = fetch,
  symbols = FUTURES_SYMBOLS,
  intervalMs = 60_000,
  now = Date.now,
  logger = console
} = {}) {
  if (!store || typeof store.saveFuturesMarketBatch !== "function") {
    throw new Error("A paper store with saveFuturesMarketBatch is required.");
  }
  if (!Array.isArray(symbols) || !symbols.length ||
      new Set(symbols).size !== symbols.length ||
      symbols.some((symbol) => !FUTURES_SYMBOLS.includes(symbol))) {
    throw new Error("Collector symbols must be supported Binance USD-M Futures symbols.");
  }
  if (!Number.isFinite(intervalMs) || intervalMs < 10_000) {
    throw new Error("Futures collector interval must be at least 10 seconds.");
  }
  if (typeof fetchImpl !== "function" || typeof now !== "function") {
    throw new Error("Futures collector fetch and clock dependencies must be functions.");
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
        const [klineRows, markKlineRows, markPayload, fundingRows] = await Promise.all([
          fetchPublicFuturesJson("/fapi/v1/klines", {
            symbol, interval: "5m", limit: 3
          }, fetchImpl),
          fetchPublicFuturesJson("/fapi/v1/markPriceKlines", {
            symbol, interval: "5m", limit: 3
          }, fetchImpl),
          fetchPublicFuturesJson("/fapi/v1/premiumIndex", { symbol }, fetchImpl),
          fetchPublicFuturesJson("/fapi/v1/fundingRate", {
            symbol,
            startTime: Math.max(0, capturedAt - FUNDING_LOOKBACK_MS),
            endTime: capturedAt,
            limit: 100
          }, fetchImpl)
        ]);
        return {
          candles: parseClosedFuturesCandles(klineRows, symbol, capturedAt),
          markCandles: parseClosedFuturesMarkCandles(markKlineRows, symbol, capturedAt),
          markPrices: [parseFuturesMarkPrice(markPayload, symbol, capturedAt)],
          fundingRates: parseFuturesFundingRates(fundingRows, symbol, capturedAt)
        };
      }));
      const batch = {
        candles: batches.flatMap((item) => item.candles),
        markCandles: batches.flatMap((item) => item.markCandles),
        fundingRates: batches.flatMap((item) => item.fundingRates),
        markPrices: batches.flatMap((item) => item.markPrices)
      };
      const saved = await store.saveFuturesMarketBatch(batch);
      return {
        skipped: false,
        fetched: batch.candles.length,
        fundingRecords: batch.fundingRates.length,
        markSnapshots: batch.markPrices.length,
        saved
      };
    } catch (error) {
      logger.warn?.("Futures market collection failed:", error?.message || error);
      return { skipped: false, fetched: 0, fundingRecords: 0, markSnapshots: 0, saved: 0,
        error: error?.message || "Futures collection failed" };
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
