import { writeFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
import { runBacktest, DAY_MS } from "../src/strategy/backtest.js";
import { buildWalkForwardWindows, summarizeWalkForwardFolds } from "../src/strategy/walkForward.js";
import { computeBuyAndHoldBenchmark } from "../src/strategy/benchmarks.js";

const SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT"];
const FIVE_MINUTES = 5 * 60 * 1000;
const WARMUP_DAYS = 15;
const TEST_DAYS = 30;
const TOTAL_DAYS = WARMUP_DAYS + TEST_DAYS * 3;
const ARCHIVE_BASE = "https://data.binance.vision/data/spot/daily/klines";
const CONCURRENCY = 8;

function unzipFirstCsv(zip) {
  if (!Buffer.isBuffer(zip) || zip.length < 22) throw new Error("ZIP arşivi boş veya bozuk.");
  let eocd = -1;
  for (let offset = zip.length - 22; offset >= Math.max(0, zip.length - 65557); offset -= 1) {
    if (zip.readUInt32LE(offset) === 0x06054b50) { eocd = offset; break; }
  }
  if (eocd < 0) throw new Error("ZIP bitiş kaydı bulunamadı.");
  const entries = zip.readUInt16LE(eocd + 10);
  let cursor = zip.readUInt32LE(eocd + 16);
  for (let index = 0; index < entries; index += 1) {
    if (zip.readUInt32LE(cursor) !== 0x02014b50) throw new Error("ZIP merkez dizini geçersiz.");
    const method = zip.readUInt16LE(cursor + 10);
    const compressedSize = zip.readUInt32LE(cursor + 20);
    const nameLength = zip.readUInt16LE(cursor + 28);
    const extraLength = zip.readUInt16LE(cursor + 30);
    const commentLength = zip.readUInt16LE(cursor + 32);
    const localOffset = zip.readUInt32LE(cursor + 42);
    const name = zip.toString("utf8", cursor + 46, cursor + 46 + nameLength);
    cursor += 46 + nameLength + extraLength + commentLength;
    if (!name.toLowerCase().endsWith(".csv")) continue;
    if (zip.readUInt32LE(localOffset) !== 0x04034b50) throw new Error("ZIP yerel dosya başlığı geçersiz.");
    const localNameLength = zip.readUInt16LE(localOffset + 26);
    const localExtraLength = zip.readUInt16LE(localOffset + 28);
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = zip.subarray(dataOffset, dataOffset + compressedSize);
    if (compressed.length !== compressedSize) throw new Error("ZIP CSV verisi eksik.");
    if (method === 0) return compressed.toString("utf8");
    if (method === 8) return inflateRawSync(compressed).toString("utf8");
    throw new Error("Desteklenmeyen ZIP sıkıştırma yöntemi: " + method);
  }
  throw new Error("ZIP içinde CSV dosyası bulunamadı.");
}

function parseArchiveCsv(csv, startTime, endTime) {
  const candles = [];
  for (const line of csv.split(/\r?\n/)) {
    if (!line) continue;
    const row = line.split(",");
    if (row.length < 7 || !/^\d+$/.test(row[0])) continue;
    let openTime = Number(row[0]);
    let closeTime = Number(row[6]);
    // Binance Spot archive timestamps changed from milliseconds to microseconds in 2025.
    if (openTime > 1e14) { openTime = Math.floor(openTime / 1000); closeTime = Math.floor(closeTime / 1000); }
    const candle = {
      openTime, open: Number(row[1]), high: Number(row[2]), low: Number(row[3]),
      close: Number(row[4]), volume: Number(row[5]), closeTime
    };
    if (!Object.values(candle).every(Number.isFinite)) continue;
    if (candle.openTime >= startTime && candle.openTime <= endTime && candle.closeTime < Date.now()) candles.push(candle);
  }
  return candles;
}

function utcDate(value) {
  return new Date(value).toISOString().slice(0, 10);
}
function addUtcDays(date, days) {
  const value = new Date(date + "T00:00:00.000Z");
  value.setUTCDate(value.getUTCDate() + days);
  return utcDate(value.getTime());
}
function dateRange(start, end) {
  const dates = [];
  for (let date = start; date <= end; date = addUtcDays(date, 1)) dates.push(date);
  return dates;
}

async function fetchDailyArchive(symbol, date, startTime, endTime) {
  const file = symbol + "-5m-" + date + ".zip";
  const url = ARCHIVE_BASE + "/" + symbol + "/5m/" + file;
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
      if (!response.ok) throw new Error("HTTP " + response.status + " " + url);
      const csv = unzipFirstCsv(Buffer.from(await response.arrayBuffer()));
      return parseArchiveCsv(csv, startTime, endTime);
    } catch (error) {
      lastError = error;
      if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, attempt * 750));
    }
  }
  throw new Error(symbol + " " + date + " tarihli Binance Vision arşivi alınamadı: " + (lastError?.message || "bilinmeyen hata"));
}

async function mapWithConcurrency(items, limit, mapper) {
  const output = new Array(items.length);
  let next = 0;
  async function worker() {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      output[index] = await mapper(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return output;
}

async function fetchCandles(symbol, dates, startTime, endTime) {
  const tasks = dates.map((date) => ({ symbol, date }));
  const batches = await mapWithConcurrency(tasks, CONCURRENCY, ({ date }) => fetchDailyArchive(symbol, date, startTime, endTime));
  const received = batches.flat();
  const unique = new Map(received.map((candle) => [candle.openTime, candle]));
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
      receivedRows: received.length,
      uniqueCandles: sorted.length,
      duplicateRows: received.length - sorted.length,
      missingBars,
      largestGapBars,
      coveragePct: Number((sorted.length / (Math.floor((endTime - startTime) / FIVE_MINUTES) + 1) * 100).toFixed(3))
    }
  };
}

async function main() {
  const now = Date.now();
  const todayUtc = utcDate(now);
  const yesterdayUtc = addUtcDays(todayUtc, -1);
  // Daily archives are published after UTC day close; use the last fully completed UTC day.
  const dataEnd = Date.parse(todayUtc + "T00:00:00.000Z") - 1;
  // Anchor the start to the same completed-day boundary so the requested 15 + 3x30 day span is exact.
  const dataStart = Math.floor((dataEnd + 1 - TOTAL_DAYS * DAY_MS) / FIVE_MINUTES) * FIVE_MINUTES;
  const dates = dateRange(utcDate(dataStart), yesterdayUtc);
  const entries = await Promise.all(SYMBOLS.map(async (symbol) => [
    symbol, await fetchCandles(symbol, dates, dataStart, dataEnd)
  ]));
  const candlesBySymbol = Object.fromEntries(entries.map(([symbol, result]) => [symbol, result.candles]));
  const counts = Object.fromEntries(entries.map(([symbol, result]) => [symbol, result.candles.length]));
  const dataQuality = Object.fromEntries(entries.map(([symbol, result]) => [symbol, result.quality]));
  if (entries.some(([, result]) => result.quality.coveragePct < 99.5 || result.quality.missingBars > 0)) {
    throw new Error("Spot mum verisi kapsaması %99.5 altında veya eksik mum bulundu: " + JSON.stringify(dataQuality));
  }

  const windows = buildWalkForwardWindows({ startTime: dataStart, endTime: dataEnd, warmupDays: WARMUP_DAYS, testDays: TEST_DAYS });
  if (windows.length !== 3) throw new Error("Beklenen 3 bağımsız test penceresi oluşturulamadı: " + windows.length);
  const folds = windows.map((window, index) => {
    const result = runBacktest({
      candlesBySymbol, startTime: window.testStart, endTime: window.testEnd,
      settings: { marketType: "SPOT", startingBalance: 100, maxLeverage: 1, allowShort: false }
    });
    return {
      index: index + 1,
      warmupStart: new Date(window.warmupStart).toISOString(),
      start: new Date(window.testStart).toISOString(),
      end: new Date(window.testEnd).toISOString(),
      metrics: result.metrics,
      benchmark: computeBuyAndHoldBenchmark({
        candlesBySymbol, startTime: window.testStart, endTime: window.testEnd,
        startingBalance: 100, feeRate: 0.0004, spreadRate: 0.0002, slippageRate: 0.0002
      }),
      period: result.period,
      trades: result.trades
    };
  });
  const metricsOnly = summarizeWalkForwardFolds(folds);
  const report = {
    generatedAt: new Date().toISOString(),
    mode: "WALK_FORWARD_HISTORICAL_PAPER_BACKTEST",
    dataSource: "Official Binance Vision Spot daily 5m kline archives; OHLCV only, no historical order-book or taker-flow snapshots",
    sourceUrl: "https://data.binance.vision/data/spot/daily/klines",
    symbols: SYMBOLS,
    fetchedCandles: counts,
    dataQuality,
    assumptions: {
      market: "SPOT", leverage: 1, allowShort: false, warmupDays: WARMUP_DAYS,
      testDays: TEST_DAYS, startingBalancePerFold: 100, eachFoldIndependent: true,
      latestIncludedUtcDate: yesterdayUtc, timestampsNormalizedToMilliseconds: true
    },
    summary: metricsOnly,
    folds
  };
  writeFileSync("walk-forward-backtest-report.json", JSON.stringify(report, null, 2));
  console.log("WALK_FORWARD_REPORT_BEGIN");
  console.log(JSON.stringify(report, null, 2));
  console.log("WALK_FORWARD_REPORT_END");
}
main().catch((error) => {
  console.error("WALK_FORWARD_BACKTEST_FAILED:", error?.stack || error?.message || String(error));
  process.exitCode = 1;
});
