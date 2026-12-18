import { buildWalkForwardWindows, summarizeWalkForwardFolds } from "./walkForward.js";
import { loadStoredFuturesMarketData, STORED_FUTURES_SYMBOLS } from "./storedFuturesMarket.js";
import { runFuturesPaperBacktest } from "./futuresBacktest.js";

const FIVE_MINUTES = 5 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
export const FUTURES_MINIMUM_COVERAGE_PCT = 99.5;

/**
 * Chronological out-of-sample Futures paper evaluation.
 * startTime is the first 5m candle open; endTime is the final 5m candle close.
 */
export async function runStoredFuturesWalkForward({
  symbols = [...STORED_FUTURES_SYMBOLS],
  startTime,
  endTime,
  warmupDays = 15,
  testDays = 30,
  stepDays = testDays,
  settings = {},
  fetchImpl = fetch,
  pageLimit = 5000,
  maxCandlesPerSymbol = 50000,
  maxFundingPerSymbol = 5000,
  evaluator
} = {}) {
  if (!Number.isSafeInteger(startTime) || !Number.isSafeInteger(endTime) ||
      startTime < 0 || endTime <= startTime ||
      startTime % FIVE_MINUTES !== 0 ||
      (endTime + 1 - startTime) % FIVE_MINUTES !== 0 ||
      !Number.isInteger(warmupDays) || !Number.isInteger(testDays) ||
      !Number.isInteger(stepDays) || warmupDays < 1 || testDays < 1 || stepDays < 1) {
    throw new Error("Stored Futures walk-forward range must align to complete 5m candles.");
  }

  const windows = buildWalkForwardWindows({ startTime, endTime, warmupDays, testDays, stepDays });
  const history = await loadStoredFuturesMarketData({
    symbols, fromTime: startTime, toTime: endTime,
    pageLimit, maxCandlesPerSymbol, maxFundingPerSymbol, fetchImpl
  });

  const folds = windows.map((window, index) => {
    const expectedCandles = (window.testEnd + 1 - window.warmupStart) / FIVE_MINUTES;
    const coverage = {};
    const timestampSets = {};
    for (const symbol of symbols) {
      const contract = history.candlesBySymbol[symbol].filter((item) =>
        item.openTime >= window.warmupStart && item.closeTime <= window.testEnd);
      const marks = history.markPriceCandlesBySymbol[symbol].filter((item) =>
        item.openTime >= window.warmupStart && item.closeTime <= window.testEnd);
      const contractTimes = new Set(contract.map((item) => item.openTime));
      const markTimes = new Set(marks.map((item) => item.openTime));
      const common = new Set([...contractTimes].filter((time) => markTimes.has(time)));
      const fundingRecords = history.derivativesBySymbol[symbol].funding.filter((item) =>
        item.fundingTime >= window.warmupStart && item.fundingTime <= window.testEnd
      ).length;
      timestampSets[symbol] = common;
      coverage[symbol] = {
        expectedCandles,
        contractCandles: contract.length,
        markPriceCandles: marks.length,
        fundingRecords,
        contractCoveragePct: Number((contract.length / expectedCandles * 100).toFixed(3)),
        markCoveragePct: Number((marks.length / expectedCandles * 100).toFixed(3)),
        alignedCoveragePct: Number((common.size / expectedCandles * 100).toFixed(3))
      };
    }
    const sharedTimes = [...timestampSets[symbols[0]]]
      .filter((time) => symbols.every((symbol) => timestampSets[symbol].has(time)));
    const sharedCoveragePct = Number((sharedTimes.length / expectedCandles * 100).toFixed(3));
    const insufficient = Object.entries(coverage).filter(([, item]) =>
      item.contractCoveragePct < FUTURES_MINIMUM_COVERAGE_PCT ||
      item.markCoveragePct < FUTURES_MINIMUM_COVERAGE_PCT ||
      item.alignedCoveragePct < FUTURES_MINIMUM_COVERAGE_PCT || item.fundingRecords < 1
    );
    if (insufficient.length || sharedCoveragePct < FUTURES_MINIMUM_COVERAGE_PCT) {
      const details = insufficient.map(([symbol, item]) =>
        symbol + " contract=" + item.contractCoveragePct + "% mark=" + item.markCoveragePct +
        "% aligned=" + item.alignedCoveragePct + "% fundingRecords=" + item.fundingRecords
      );
      if (sharedCoveragePct < FUTURES_MINIMUM_COVERAGE_PCT) {
        details.push("cross-symbol shared=" + sharedCoveragePct + "%");
      }
      throw new Error("Futures walk-forward fold " + (index + 1) +
        " rejected: market data or funding coverage below " + FUTURES_MINIMUM_COVERAGE_PCT +
        "% (" + details.join(", ") + ").");
    }

    const report = runFuturesPaperBacktest({
      candlesBySymbol: history.candlesBySymbol,
      markPriceCandlesBySymbol: history.markPriceCandlesBySymbol,
      derivativesBySymbol: history.derivativesBySymbol,
      startTime: window.testStart,
      endTime: window.testEnd,
      settings: {
        ...settings,
        marketType: "FUTURES",
        allowShort: settings.allowShort ?? true,
        maxLeverage: settings.maxLeverage ?? 5,
        riskPerTrade: settings.riskPerTrade ?? 0.005,
        dailyLossLimit: settings.dailyLossLimit ?? 0.015
      },
      ...(evaluator ? { evaluator } : {})
    });
    return {
      index: index + 1,
      warmupStart: window.warmupStart,
      testStart: window.testStart,
      testEnd: window.testEnd,
      coverage: {
        ...coverage,
        crossSymbolShared: { expectedCandles, availableCandles: sharedTimes.length, coveragePct: sharedCoveragePct }
      },
      metrics: report.metrics,
      period: report.period,
      settings: report.settings
    };
  });

  return {
    mode: "STORED_BINANCE_USDM_FUTURES_WALK_FORWARD",
    market: "BINANCE_USDM_FUTURES",
    timeframe: "5m",
    minimumCoveragePct: FUTURES_MINIMUM_COVERAGE_PCT,
    settings: {
      marketType: "FUTURES",
      allowShort: settings.allowShort ?? true,
      maxLeverage: settings.maxLeverage ?? 5,
      riskPerTrade: settings.riskPerTrade ?? 0.005,
      dailyLossLimit: settings.dailyLossLimit ?? 0.015,
      maintenanceMarginRate: settings.maintenanceMarginRate ?? 0.005,
      liquidationFeeRate: settings.liquidationFeeRate ?? 0.005
    },
    summary: summarizeWalkForwardFolds(folds.map((fold) => ({
      start: fold.testStart, end: fold.testEnd, metrics: fold.metrics
    }))),
    folds
  };
}

export { FIVE_MINUTES, DAY_MS };
