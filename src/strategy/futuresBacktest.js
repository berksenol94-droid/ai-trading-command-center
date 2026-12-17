import { runBacktest } from "./backtest.js";
import { evaluateMarket } from "./scanner.js";
import { FUTURES_SYMBOLS } from "../../server/futuresMarket.js";

const finite = (value) => typeof value === "number" && Number.isFinite(value);
const FIVE_MINUTES = 5 * 60 * 1000;

/**
 * Strict entry point for Binance USD-M Futures historical paper simulations.
 * Requires separate contract-price, mark-price and funding histories.
 */
export function runFuturesPaperBacktest({
  candlesBySymbol,
  markPriceCandlesBySymbol,
  derivativesBySymbol,
  startTime,
  endTime,
  settings = {},
  evaluator
} = {}) {
  const symbols = Object.keys(candlesBySymbol || {});
  if (!symbols.length || symbols.some((symbol) => !FUTURES_SYMBOLS.includes(symbol))) {
    throw new Error("Futures backtest requires supported Binance USD-M symbols.");
  }
  if (!Number.isSafeInteger(startTime) || !Number.isSafeInteger(endTime) ||
      startTime < 0 || endTime <= startTime ||
      startTime % FIVE_MINUTES !== 0 || (endTime + 1 - startTime) % FIVE_MINUTES !== 0) {
    throw new Error("Futures backtest range must align to complete 5m candles.");
  }
  for (const symbol of symbols) {
    const candles = candlesBySymbol[symbol];
    const markCandles = markPriceCandlesBySymbol?.[symbol];
    const funding = derivativesBySymbol?.[symbol]?.funding;
    if (!Array.isArray(candles) || !candles.length ||
        candles.some((candle) => candle?.symbol !== symbol ||
          candle?.timeframe !== "5m" || candle?.source !== "BINANCE_USDM_FUTURES") ||
        !Array.isArray(markCandles) || !markCandles.length ||
        markCandles.some((candle) => candle?.symbol !== symbol ||
          candle?.timeframe !== "5m" || candle?.source !== "BINANCE_USDM_MARK_PRICE") ||
        !Array.isArray(funding)) {
      throw new Error("Futures backtest requires separate validated contract, mark-price and funding data for " + symbol + ".");
    }
    for (const rows of [candles, markCandles]) {
      for (let index = 0; index < rows.length; index += 1) {
        const candle = rows[index];
        if (![candle.openTime, candle.closeTime, candle.open, candle.high, candle.low, candle.close].every(finite) ||
            candle.openTime % FIVE_MINUTES !== 0 ||
            candle.closeTime !== candle.openTime + FIVE_MINUTES - 1 ||
            [candle.open, candle.high, candle.low, candle.close].some((price) => price <= 0) ||
            candle.high < Math.max(candle.open, candle.close, candle.low) ||
            candle.low > Math.min(candle.open, candle.close, candle.high) ||
            (index > 0 && candle.openTime <= rows[index - 1].openTime)) {
          throw new Error("Futures backtest candle history is malformed or unordered for " + symbol + ".");
        }
      }
    }
    let previousFundingTime = -1;
    for (const item of funding) {
      if (item?.symbol !== symbol || !finite(item.fundingTime) ||
          !finite(item.fundingRate) || !finite(item.markPrice) ||
          item.fundingTime <= previousFundingTime || item.fundingRate < -0.05 ||
          item.fundingRate > 0.05 || item.markPrice <= 0 ||
          item.source !== "BINANCE_USDM_FUTURES") {
        throw new Error("Futures funding history is malformed or unordered for " + symbol + ".");
      }
      previousFundingTime = item.fundingTime;
    }
  }

  const maxLeverage = settings.maxLeverage ?? 5;
  const allowShort = settings.allowShort ?? true;
  if (!finite(maxLeverage) || maxLeverage < 1 || maxLeverage > 125 ||
      typeof allowShort !== "boolean") {
    throw new Error("Futures paper leverage or direction settings are invalid.");
  }

  return runBacktest({
    candlesBySymbol,
    markPriceCandlesBySymbol,
    derivativesBySymbol,
    startTime,
    endTime,
    evaluator: evaluator || ((market) => evaluateMarket(market, { allowShort })),
    settings: {
      ...settings,
      marketType: "FUTURES",
      allowShort,
      maxLeverage,
      riskPerTrade: settings.riskPerTrade ?? 0.005,
      dailyLossLimit: settings.dailyLossLimit ?? 0.015,
      maintenanceMarginRate: settings.maintenanceMarginRate ?? 0.005,
      liquidationFeeRate: settings.liquidationFeeRate ?? 0.005
    }
  });
}

export { FIVE_MINUTES };
