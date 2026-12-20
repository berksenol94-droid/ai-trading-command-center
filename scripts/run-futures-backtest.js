import {
  fetchFuturesHistoricalData,
  buildFuturesHistoricalSignals,
  FUTURES_HISTORICAL_DEFAULT_SYMBOLS,
  FUTURES_INTERVAL_MS
} from "../src/strategy/futuresHistoricalData.js";
import { runFuturesBacktest } from "../src/strategy/futuresBacktest.js";
import { readFile } from "node:fs/promises";

const DAY_MS = 86_400_000;
const args = Object.fromEntries(process.argv.slice(2).map((item) => {
  const [key, ...rest] = item.replace(/^--/, "").split("=");
  return [key, rest.join("=") || true];
}));
const days = Number(args.days || 30);
const folds = Number(args.folds || 1);
const warmupDays = Number(args["warmup-days"] || 15);
const symbols = args.symbols
  ? String(args.symbols).split(",").map((value) => value.trim().toUpperCase()).filter(Boolean)
  : FUTURES_HISTORICAL_DEFAULT_SYMBOLS;
const minCoveragePct = Number(args["min-coverage"] || 99.5);
if (!Number.isInteger(days) || days < 2 || days > 365) {
  throw new Error("--days must be a whole number from 2 to 365.");
}
if (!Number.isInteger(folds) || folds < 1 || folds > 10 || folds > days) {
  throw new Error("--folds must be a whole number from 1 to 10 and no greater than --days.");
}
if (!Number.isInteger(warmupDays) || warmupDays < 10 || warmupDays > 60) {
  throw new Error("--warmup-days must be a whole number from 10 to 60.");
}
if (!Number.isFinite(minCoveragePct) || minCoveragePct < 95 || minCoveragePct > 100) {
  throw new Error("--min-coverage must be between 95 and 100.");
}

const interval = "5m";
const intervalMs = FUTURES_INTERVAL_MS[interval];
const requestedEndDate = args["end-date"] ? new Date(String(args["end-date"]) + "T23:59:59.999Z") : null;
if (requestedEndDate && (Number.isNaN(requestedEndDate.getTime()) ||
    requestedEndDate.toISOString().slice(0, 10) !== String(args["end-date"]))) {
  throw new Error("--end-date must use YYYY-MM-DD.");
}
const endTime = requestedEndDate
  ? requestedEndDate.getTime()
  : Math.floor((Date.now() - intervalMs) / intervalMs) * intervalMs - 1;
const outOfSampleStart = endTime - days * DAY_MS + 1;
const startTime = outOfSampleStart - warmupDays * DAY_MS;
let history;
if (args["data-file"]) {
  console.error("Loading checksum-verified Binance Vision archive data. No private credentials or real orders are used.");
  history = JSON.parse(await readFile(String(args["data-file"]), "utf8"));
  if (history.source !== "BINANCE_VISION_CHECKSUM_VERIFIED_USDM_ARCHIVE") {
    throw new Error("--data-file is not a recognized Binance Vision archive export.");
  }
  if (history.startTime > startTime || history.endTime < endTime ||
      symbols.some((symbol) => !history.candlesBySymbol?.[symbol] ||
        !history.markPriceCandlesBySymbol?.[symbol] || !history.fundingBySymbol?.[symbol])) {
    throw new Error("Binance Vision archive file does not cover the requested symbols and warm-up/backtest window.");
  }
} else {
  console.error("Downloading public Binance USDⓈ-M history. No private credentials or real orders are used.");
  history = await fetchFuturesHistoricalData({
    symbols, interval, startTime, endTime, minCoveragePct, includeMarkPrice: true
  });
}
const generated = buildFuturesHistoricalSignals({
  candlesBySymbol: history.candlesBySymbol,
  threshold: 65,
  allowShort: true
});
const settings = {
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
};
const foldDuration = days * DAY_MS / folds;
const foldReports = [];
for (let index = 0; index < folds; index += 1) {
  const foldStart = outOfSampleStart + Math.floor(index * foldDuration);
  const foldEnd = outOfSampleStart + Math.floor((index + 1) * foldDuration) - 1;
  const report = runFuturesBacktest({
    candlesBySymbol: history.candlesBySymbol,
    markPriceCandlesBySymbol: history.markPriceCandlesBySymbol,
    contractInfoBySymbol: history.contractInfoBySymbol,
    signalsBySymbol: generated.signalsBySymbol,
    fundingBySymbol: history.fundingBySymbol,
    startTime: foldStart,
    endTime: foldEnd,
    settings
  });
  foldReports.push({
    fold: index + 1,
    period: report.period,
    metrics: report.metrics,
    trades: report.trades
  });
}
const totalTrades = foldReports.reduce((sum, fold) => sum + fold.metrics.totalTrades, 0);
const totalWins = foldReports.reduce((sum, fold) => sum + fold.metrics.wins, 0);
const totalLosses = foldReports.reduce((sum, fold) => sum + fold.metrics.losses, 0);
const bySide = Object.fromEntries(["LONG", "SHORT"].map((side) => {
  const parts = foldReports.map((fold) => fold.metrics.bySide[side]);
  const trades = parts.reduce((sum, item) => sum + item.trades, 0);
  return [side, {
    trades,
    wins: parts.reduce((sum, item) => sum + item.wins, 0),
    losses: parts.reduce((sum, item) => sum + item.losses, 0),
    netPnl: Number(parts.reduce((sum, item) => sum + item.netPnl, 0).toFixed(4)),
    winRatePct: trades
      ? Number((parts.reduce((sum, item) => sum + item.wins, 0) / trades * 100).toFixed(2))
      : 0
  }];
}));
const output = {
  mode: folds > 1 ? "BINANCE_USDM_FUTURES_WALK_FORWARD_PAPER" : "BINANCE_USDM_FUTURES_HISTORICAL_PAPER",
  safety: "PAPER_ONLY_NO_AUTHENTICATED_ORDERS",
  dataSource: history.source,
  contractExchangeFiltersApplied: Boolean(history.contractInfoBySymbol),
  fundingMarkPriceMethod: history.fundingMarkPriceMethod || "BINANCE_FUNDING_SETTLEMENT_MARK_PRICE_API",
  symbols,
  interval,
  warmupDays,
  outOfSampleDays: days,
  folds,
  settings,
  aggregate: {
    totalTrades, wins: totalWins, losses: totalLosses,
    winRatePct: totalTrades ? Number((totalWins / totalTrades * 100).toFixed(2)) : 0,
    averageFoldReturnPct: Number((foldReports.reduce((sum, fold) => sum + fold.metrics.returnPct, 0) / folds).toFixed(3)),
    worstFoldDrawdownPct: Number(Math.max(...foldReports.map((fold) => fold.metrics.maxDrawdownPct)).toFixed(3)),
    bySide
  },
  signalDiagnostics: generated.diagnosticsBySymbol,
  coverage: history.coverageBySymbol,
  fundingRows: Object.fromEntries(symbols.map((symbol) => [
    symbol, history.fundingBySymbol[symbol]?.length || 0
  ])),
  foldReports
};
console.log(JSON.stringify(output, null, 2));
