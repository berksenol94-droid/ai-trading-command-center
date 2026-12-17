import { runBacktest } from "./backtest.js";
import { buildWalkForwardWindows, summarizeWalkForwardFolds } from "./walkForward.js";
import { loadStoredSpotCandles, STORED_SPOT_SYMBOLS } from "./storedCandles.js";

const FIVE_MINUTES = 5 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MINIMUM_COVERAGE_PCT = 99.5;

/**
 * Run chronological out-of-sample folds using persisted Binance Spot candles.
 * startTime is the first candle open time; endTime is the final candle close time.
 * Spot-only execution constraints are enforced regardless of caller settings.
 */
export async function runStoredSpotWalkForward({
  symbols = [...STORED_SPOT_SYMBOLS],
  startTime,
  endTime,
  warmupDays = 15,
  testDays = 30,
  stepDays = testDays,
  settings = {},
  fetchImpl = fetch,
  pageLimit = 5000,
  maxCandlesPerSymbol = 50000,
  evaluator
} = {}) {
  if (!Number.isSafeInteger(startTime) || !Number.isSafeInteger(endTime) ||
      !Number.isSafeInteger(endTime + 1) ||
      startTime < 0 || endTime <= startTime ||
      startTime % FIVE_MINUTES !== 0 ||
      (endTime + 1 - startTime) % FIVE_MINUTES !== 0 ||
      !Number.isInteger(warmupDays) || !Number.isInteger(testDays) ||
      !Number.isInteger(stepDays) || warmupDays < 1 || testDays < 1 || stepDays < 1) {
    throw new Error("Stored Spot walk-forward range must align to complete 5m candles.");
  }
  if ((settings.marketType !== undefined && settings.marketType !== "SPOT") ||
      (settings.allowShort !== undefined && settings.allowShort !== false) ||
      (settings.maxLeverage !== undefined && settings.maxLeverage !== 1) ||
      (settings.positionSizingMode !== undefined && settings.positionSizingMode !== "RISK_BUDGET") ||
      (settings.targetLeverage !== undefined && settings.targetLeverage !== 1)) {
    throw new Error("Stored Spot walk-forward accepts only LONG-only, 1x, risk-budget settings.");
  }

  // buildWalkForwardWindows uses an exclusive end boundary; this API accepts
  // the final candle close timestamp, so include its trailing millisecond.
  const windows = buildWalkForwardWindows({
    startTime,
    endTime: endTime + 1,
    warmupDays,
    testDays,
    stepDays
  });
  const candlesBySymbol = await loadStoredSpotCandles({
    symbols,
    fromTime: startTime,
    toTime: endTime,
    limit: pageLimit,
    maxCandlesPerSymbol,
    fetchImpl
  });

  const folds = windows.map((window, index) => {
    const expectedCandles = (window.testEnd + 1 - window.warmupStart) / FIVE_MINUTES;
    const coverage = Object.fromEntries(symbols.map((symbol) => {
      const available = (candlesBySymbol[symbol] || []).filter((candle) =>
        candle.openTime >= window.warmupStart && candle.openTime <= window.testEnd
      ).length;
      return [symbol, {
        expectedCandles,
        availableCandles: available,
        coveragePct: Number((available / expectedCandles * 100).toFixed(3))
      }];
    }));
    const insufficient = Object.entries(coverage).filter(([, item]) =>
      item.coveragePct < MINIMUM_COVERAGE_PCT
    );
    const openTimesBySymbol = Object.fromEntries(symbols.map((symbol) => [
      symbol,
      new Set((candlesBySymbol[symbol] || [])
        .filter((candle) => candle.openTime >= window.warmupStart && candle.openTime <= window.testEnd)
        .map((candle) => candle.openTime))
    ]));
    const commonOpenTimes = [...openTimesBySymbol[symbols[0]]]
      .filter((openTime) => symbols.every((symbol) => openTimesBySymbol[symbol].has(openTime)));
    const commonCoveragePct = Number((commonOpenTimes.length / expectedCandles * 100).toFixed(3));
    if (insufficient.length || commonCoveragePct < MINIMUM_COVERAGE_PCT) {
      const details = insufficient.map(([symbol, item]) =>
        symbol + " " + item.coveragePct + "%"
      );
      if (commonCoveragePct < MINIMUM_COVERAGE_PCT) {
        details.push("shared timestamps " + commonCoveragePct + "%");
      }
      throw new Error("Walk-forward fold " + (index + 1) +
        " rejected: candle coverage below " + MINIMUM_COVERAGE_PCT + "% (" + details.join(", ") + ").");
    }
    coverage.sharedTimestamps = {
      expectedCandles,
      availableCandles: commonOpenTimes.length,
      coveragePct: commonCoveragePct
    };

    const result = runBacktest({
      candlesBySymbol,
      startTime: window.testStart,
      endTime: window.testEnd,
      settings: {
        ...settings,
        marketType: "SPOT",
        allowShort: false,
        maxLeverage: 1,
        positionSizingMode: "RISK_BUDGET",
        targetLeverage: 1
      },
      ...(evaluator ? { evaluator } : {})
    });
    return {
      index: index + 1,
      warmupStart: window.warmupStart,
      testStart: window.testStart,
      testEnd: window.testEnd,
      coverage,
      metrics: result.metrics,
      period: result.period,
      settings: result.settings
    };
  });

  return {
    mode: "STORED_BINANCE_SPOT_WALK_FORWARD",
    market: "BINANCE_SPOT",
    timeframe: "5m",
    minimumCoveragePct: MINIMUM_COVERAGE_PCT,
    settings: {
      marketType: "SPOT",
      allowShort: false,
      maxLeverage: 1,
      positionSizingMode: "RISK_BUDGET",
      startingBalance: settings.startingBalance ?? 100,
      riskPerTrade: settings.riskPerTrade ?? 0.005
    },
    summary: summarizeWalkForwardFolds(folds.map((fold) => ({
      start: fold.testStart,
      end: fold.testEnd,
      metrics: fold.metrics
    }))),
    folds
  };
}

export { MINIMUM_COVERAGE_PCT, FIVE_MINUTES, DAY_MS };
