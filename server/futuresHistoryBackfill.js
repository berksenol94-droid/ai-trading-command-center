import {
  FUTURES_SYMBOLS,
  FUTURES_CANDLE_MS,
  fetchPublicFuturesJson,
  parseClosedFuturesCandles,
  parseClosedFuturesMarkCandles,
  parseFuturesFundingRates
} from "./futuresMarket.js";

const DAY_MS = 24 * 60 * 60 * 1000;

export async function backfillFuturesMarketHistory({
  store,
  symbols = FUTURES_SYMBOLS,
  days = 105,
  pageLimit = 1000,
  fetchImpl = fetch,
  now = Date.now,
  logger = console
} = {}) {
  if (!store || typeof store.saveFuturesMarketBatch !== "function" ||
      !Array.isArray(symbols) || !symbols.length ||
      symbols.some((symbol) => !FUTURES_SYMBOLS.includes(symbol)) ||
      !Number.isInteger(days) || days < 1 || days > 300 ||
      !Number.isInteger(pageLimit) || pageLimit < 1 || pageLimit > 1000 ||
      typeof fetchImpl !== "function" || typeof now !== "function") {
    throw new Error("Invalid Binance USD-M Futures history backfill configuration.");
  }
  const capturedAt = now();
  const fromTime = Math.floor((capturedAt - days * DAY_MS) / FUTURES_CANDLE_MS) * FUTURES_CANDLE_MS;
  const toTime = capturedAt - 1;
  const result = { market: "BINANCE_USDM_FUTURES", fromTime, toTime, days, symbols: {} };

  const expectedCandlesForRange = Math.floor((capturedAt - fromTime) / FUTURES_CANDLE_MS);
  const minimumCandlesForRange = Math.ceil(expectedCandlesForRange * 0.995);
  const minimumFundingRecords = Math.ceil(days * 3 * 0.995);

  for (const symbol of symbols) {
    if (typeof store.getFuturesHistoryCoverage === "function") {
      const coverage = await store.getFuturesHistoryCoverage({ symbol, fromTime, toTime });
      if (coverage.contractCandles >= minimumCandlesForRange &&
          coverage.markPriceCandles >= minimumCandlesForRange &&
          coverage.fundingRecords >= minimumFundingRecords) {
        result.symbols[symbol] = {
          contractCandles: coverage.contractCandles,
          markPriceCandles: coverage.markPriceCandles,
          fundingRecords: coverage.fundingRecords,
          pages: 0,
          skipped: true
        };
        continue;
      }
    }
    let cursor = fromTime;
    let candleCount = 0;
    let markCandleCount = 0;
    let pages = 0;
    const maxPages = Math.ceil(days * DAY_MS / FUTURES_CANDLE_MS / pageLimit) + 2;

    while (cursor <= toTime && pages < maxPages) {
      const [contractRows, markRows] = await Promise.all([
        fetchPublicFuturesJson("/fapi/v1/klines", {
          symbol, interval: "5m", startTime: cursor, endTime: toTime, limit: pageLimit
        }, fetchImpl),
        fetchPublicFuturesJson("/fapi/v1/markPriceKlines", {
          symbol, interval: "5m", startTime: cursor, endTime: toTime, limit: pageLimit
        }, fetchImpl)
      ]);
      const candles = parseClosedFuturesCandles(contractRows, symbol, capturedAt);
      const markCandles = parseClosedFuturesMarkCandles(markRows, symbol, capturedAt);
      if (!candles.length && !markCandles.length) break;
      if (!candles.length || !markCandles.length ||
          candles.length !== markCandles.length ||
          candles.some((item, index) => item.openTime !== markCandles[index].openTime)) {
        throw new Error("Futures contract/mark history is not aligned for " + symbol + "; backfill stopped.");
      }
      const saved = await store.saveFuturesMarketBatch({ candles, markCandles });
      candleCount += candles.length;
      markCandleCount += markCandles.length;
      const nextCursor = candles[candles.length - 1].openTime + FUTURES_CANDLE_MS;
      if (!(nextCursor > cursor)) {
        throw new Error("Futures history backfill made no progress for " + symbol + ".");
      }
      cursor = nextCursor;
      pages += 1;
      logger.info?.("Futures history backfill", symbol, pages, saved, "rows");
      if (contractRows.length < pageLimit || markRows.length < pageLimit) break;
    }
    if (cursor <= toTime && pages >= maxPages) {
      throw new Error("Futures history backfill reached page limit for " + symbol + ".");
    }

    const expectedCandles = expectedCandlesForRange;
    const minimumCandles = minimumCandlesForRange;
    if (candleCount < minimumCandles || markCandleCount < minimumCandles) {
      throw new Error("Futures history backfill coverage below 99.5% for " + symbol +
        " (contract=" + candleCount + "/" + expectedCandles +
        ", mark=" + markCandleCount + "/" + expectedCandles + ").");
    }

    const fundingRows = await fetchPublicFuturesJson("/fapi/v1/fundingRate", {
      symbol, startTime: fromTime, endTime: toTime, limit: 1000
    }, fetchImpl);
    const fundingRates = parseFuturesFundingRates(fundingRows, symbol, capturedAt);
    if (fundingRates.length < minimumFundingRecords) {
      throw new Error("Futures funding history coverage below 99.5% for " + symbol +
        " (" + fundingRates.length + "/" + minimumFundingRecords + " records).");
    }
    const fundingSaved = await store.saveFuturesMarketBatch({ fundingRates });
    result.symbols[symbol] = {
      contractCandles: candleCount,
      markPriceCandles: markCandleCount,
      fundingRecords: fundingRates.length,
      fundingSaved,
      pages
    };
  }

  return result;
}

export { DAY_MS };
