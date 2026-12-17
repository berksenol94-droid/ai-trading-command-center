import {
  fetchFuturesHistoricalData,
  buildFuturesHistoricalSignals,
  FUTURES_HISTORICAL_DEFAULT_SYMBOLS,
  FUTURES_INTERVAL_MS
} from "../src/strategy/futuresHistoricalData.js";
import { runFuturesBacktest } from "../src/strategy/futuresBacktest.js";

const DAY_MS = 86_400_000;
const args = Object.fromEntries(process.argv.slice(2).map((item) => {
  const [key, ...rest] = item.replace(/^--/, "").split("=");
  return [key, rest.join("=") || true];
}));
const days = Number(args.days || 30);
const symbols = args.symbols
  ? String(args.symbols).split(",").map((value) => value.trim().toUpperCase()).filter(Boolean)
  : FUTURES_HISTORICAL_DEFAULT_SYMBOLS;
const minCoveragePct = Number(args["min-coverage"] || 99.5);
if (!Number.isInteger(days) || days < 2 || days > 365) {
  throw new Error("--days must be a whole number from 2 to 365.");
}
if (!Number.isFinite(minCoveragePct) || minCoveragePct < 95 || minCoveragePct > 100) {
  throw new Error("--min-coverage must be between 95 and 100.");
}

const interval = "5m";
const intervalMs = FUTURES_INTERVAL_MS[interval];
const endTime = Math.floor((Date.now() - intervalMs) / intervalMs) * intervalMs - 1;
const startTime = endTime - days * DAY_MS;
console.log("Downloading public Binance USDⓈ-M history. No private credentials or real orders are used.");
const history = await fetchFuturesHistoricalData({
  symbols, interval, startTime, endTime, minCoveragePct, includeMarkPrice: true
});
const generated = buildFuturesHistoricalSignals({
  candlesBySymbol: history.candlesBySymbol,
  threshold: 65,
  allowShort: true
});
const report = runFuturesBacktest({
  candlesBySymbol: history.candlesBySymbol,
  markPriceCandlesBySymbol: history.markPriceCandlesBySymbol,
  fundingBySymbol: history.fundingBySymbol,
  startTime,
  endTime,
  settings: {
    startingBalance: 100,
    leverage: 5,
    maxLeverage: 5,
    riskPerTrade: 0.005,
    dailyLossLimit: 0.015,
    feeRate: 0.0004,
    slippageRate: 0.0002,
    spreadRate: 0.0002,
    maxOpenPositions: 2,
    minNetRewardRisk: 1.5
  }
});
const output = {
  mode: "BINANCE_USDM_FUTURES_HISTORICAL_PAPER",
  safety: "PAPER_ONLY_NO_AUTHENTICATED_ORDERS",
  period: report.period,
  symbols,
  interval,
  settings: report.settings,
  metrics: report.metrics,
  signalDiagnostics: generated.diagnosticsBySymbol,
  coverage: history.coverageBySymbol,
  fundingRows: Object.fromEntries(symbols.map((symbol) => [
    symbol, history.fundingBySymbol[symbol]?.length || 0
  ])),
  trades: report.trades
};
console.log(JSON.stringify(output, null, 2));
