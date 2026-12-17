import { writeFileSync } from "node:fs";
import { runBacktest, DAY_MS } from "../src/strategy/backtest.js";
import { buildWalkForwardWindows, summarizeWalkForwardFolds } from "../src/strategy/walkForward.js";
import { computeBuyAndHoldBenchmark } from "../src/strategy/benchmarks.js";

const SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT"];
const FIVE_MINUTES = 5 * 60 * 1000;
const WARMUP_DAYS = 15;
const TEST_DAYS = 30;
const TOTAL_DAYS = WARMUP_DAYS + TEST_DAYS * 3;

async function fetchCandles(symbol, startTime, endTime) {
  const candles = [];
  let cursor = startTime;
  let page = 0;
  while (cursor <= endTime && page < 40) {
    const url = new URL("https://data-api.binance.vision/api/v3/klines");
    for (const [key, value] of Object.entries({ symbol, interval: "5m", startTime: String(cursor), endTime: String(endTime), limit: "1000" })) url.searchParams.set(key, value);
    let rows;
    let lastError;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
        if (!response.ok) throw new Error("HTTP " + response.status + " " + (await response.text()).slice(0, 200));
        rows = await response.json();
        break;
      } catch (error) {
        lastError = error;
        if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
      }
    }
    if (!Array.isArray(rows)) throw new Error(symbol + " veri alınamadı: " + (lastError?.message || "geçersiz yanıt"));
    if (!rows.length) break;
    for (const row of rows) {
      const candle = { openTime: Number(row[0]), open: Number(row[1]), high: Number(row[2]), low: Number(row[3]), close: Number(row[4]), volume: Number(row[5]), closeTime: Number(row[6]) };
      if (Object.values(candle).every(Number.isFinite) && candle.closeTime < Date.now()) candles.push(candle);
    }
    const next = Number(rows[rows.length - 1][0]) + FIVE_MINUTES;
    if (!(next > cursor)) throw new Error(symbol + " veri sayfalamasında ilerleme olmadı.");
    cursor = next;
    page += 1;
    if (rows.length < 1000) break;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  if (page >= 40 && cursor <= endTime) throw new Error(symbol + " için sayfa sınırına ulaşıldı.");
  const unique = new Map(candles.map((candle) => [candle.openTime, candle]));
  const sorted = [...unique.values()].sort((a, b) => a.openTime - b.openTime);
  let missingBars = 0;
  let largestGapBars = 0;
  for (let index = 1; index < sorted.length; index += 1) {
    const gapBars = Math.max(0, Math.round((sorted[index].openTime - sorted[index - 1].openTime) / FIVE_MINUTES) - 1);
    missingBars += gapBars;
    largestGapBars = Math.max(largestGapBars, gapBars);
  }
  return {
    candles: sorted,
    quality: {
      receivedRows: candles.length,
      uniqueCandles: sorted.length,
      duplicateRows: candles.length - sorted.length,
      missingBars,
      largestGapBars,
      coveragePct: Number((sorted.length / (Math.floor((endTime - startTime) / FIVE_MINUTES) + 1) * 100).toFixed(3))
    }
  };
}

async function main() {
  const now = Date.now();
  const dataStart = Math.floor((now - TOTAL_DAYS * DAY_MS) / FIVE_MINUTES) * FIVE_MINUTES;
  const dataEnd = now - 1;
  const entries = await Promise.all(SYMBOLS.map(async (symbol) => [symbol, await fetchCandles(symbol, dataStart, dataEnd)]));
  const candlesBySymbol = Object.fromEntries(entries.map(([symbol, result]) => [symbol, result.candles]));
  const counts = Object.fromEntries(entries.map(([symbol, result]) => [symbol, result.candles.length]));
  const dataQuality = Object.fromEntries(entries.map(([symbol, result]) => [symbol, result.quality]));
  if (entries.some(([symbol, result]) => result.quality.coveragePct < 99.5)) {
    throw new Error("Spot mum verisi kapsaması %99.5 altında: " + JSON.stringify(dataQuality));
  }

  const windows = buildWalkForwardWindows({ startTime: dataStart, endTime: dataEnd, warmupDays: WARMUP_DAYS, testDays: TEST_DAYS });
  const folds = windows.map((window, index) => {
    const result = runBacktest({ candlesBySymbol, startTime: window.testStart, endTime: window.testEnd, settings: { marketType: "SPOT", startingBalance: 100, maxLeverage: 1, allowShort: false } });
    return {
      index: index + 1,
      warmupStart: new Date(window.warmupStart).toISOString(),
      start: new Date(window.testStart).toISOString(),
      end: new Date(window.testEnd).toISOString(),
      metrics: result.metrics,
      benchmark: computeBuyAndHoldBenchmark({ candlesBySymbol, startTime: window.testStart, endTime: window.testEnd, startingBalance: 100, feeRate: 0.0004, spreadRate: 0.0002, slippageRate: 0.0002 }),
      period: result.period,
      trades: result.trades
    };
  });
  const metricsOnly = summarizeWalkForwardFolds(folds);
  const report = {
    generatedAt: new Date().toISOString(),
    mode: "WALK_FORWARD_HISTORICAL_PAPER_BACKTEST",
    dataSource: "Binance Spot public 5m klines; historical order-book bid/ask and taker-flow snapshots are not included",
    symbols: SYMBOLS,
    fetchedCandles: counts,
    dataQuality,
    assumptions: { market: "SPOT", leverage: 1, allowShort: false, warmupDays: WARMUP_DAYS, testDays: TEST_DAYS, startingBalancePerFold: 100, eachFoldIndependent: true },
    summary: metricsOnly,
    folds
  };
  writeFileSync("walk-forward-backtest-report.json", JSON.stringify(report, null, 2));
  console.log("WALK_FORWARD_REPORT_BEGIN");
  console.log(JSON.stringify(report, null, 2));
  console.log("WALK_FORWARD_REPORT_END");
}
main().catch((error) => { console.error("WALK_FORWARD_BACKTEST_FAILED:", error?.stack || error?.message || String(error)); process.exitCode = 1; });
