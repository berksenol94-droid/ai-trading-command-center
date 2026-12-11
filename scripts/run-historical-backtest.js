import { writeFileSync } from "node:fs";
import { runBacktest, DAY_MS } from "../src/strategy/backtest.js";

const SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT"];
const FIVE_MINUTES = 5 * 60 * 1000;

async function fetchCandles(symbol, startTime, endTime) {
  const candles = [];
  let cursor = startTime;
  let page = 0;
  while (cursor <= endTime && page < 20) {
    const url = new URL("https://fapi.binance.com/fapi/v1/klines");
    url.searchParams.set("symbol", symbol);
    url.searchParams.set("interval", "5m");
    url.searchParams.set("startTime", String(cursor));
    url.searchParams.set("endTime", String(endTime));
    url.searchParams.set("limit", "1500");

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
    if (!Array.isArray(rows)) throw new Error(symbol + " geçmiş veri alınamadı: " + (lastError?.message || "geçersiz yanıt"));
    if (!rows.length) break;

    const now = Date.now();
    for (const row of rows) {
      const candle = {
        openTime: Number(row[0]), open: Number(row[1]), high: Number(row[2]),
        low: Number(row[3]), close: Number(row[4]), volume: Number(row[5]), closeTime: Number(row[6])
      };
      if (Object.values(candle).every(Number.isFinite) && candle.closeTime < now) candles.push(candle);
    }
    const next = Number(rows[rows.length - 1][0]) + FIVE_MINUTES;
    if (!(next > cursor)) throw new Error(symbol + " veri sayfalamasında ilerleme olmadı.");
    cursor = next;
    page += 1;
    if (rows.length < 1500) break;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  if (page >= 20 && cursor <= endTime) throw new Error(symbol + " için sayfa sınırına ulaşıldı.");
  const unique = new Map(candles.map((candle) => [candle.openTime, candle]));
  return [...unique.values()].sort((a, b) => a.openTime - b.openTime);
}

async function main() {
  const now = Date.now();
  const intervalStart = Math.floor((now - 45 * DAY_MS) / FIVE_MINUTES) * FIVE_MINUTES;
  const testStart = Math.floor((now - 30 * DAY_MS) / FIVE_MINUTES) * FIVE_MINUTES;
  const testEnd = now - 1;
  const entries = await Promise.all(SYMBOLS.map(async (symbol) => [symbol, await fetchCandles(symbol, intervalStart, testEnd)]));
  const candlesBySymbol = Object.fromEntries(entries);
  const counts = Object.fromEntries(entries.map(([symbol, candles]) => [symbol, candles.length]));
  if (Object.values(counts).some((count) => count < 8000)) {
    throw new Error("30 günlük test ve indikatör ısınması için yeterli geçmiş veri yok: " + JSON.stringify(counts));
  }

  const result = runBacktest({
    candlesBySymbol,
    startTime: testStart,
    endTime: testEnd,
    settings: { startingBalance: 100 }
  });
  const report = {
    generatedAt: new Date().toISOString(),
    dataSource: "Binance USDⓈ-M Futures public 5m klines",
    fetchedCandles: counts,
    period: result.period,
    settings: result.settings,
    metrics: result.metrics,
    trades: result.trades
  };
  writeFileSync("historical-backtest-report.json", JSON.stringify(report, null, 2));
  console.log("HISTORICAL_BACKTEST_REPORT_BEGIN");
  console.log(JSON.stringify(report, null, 2));
  console.log("HISTORICAL_BACKTEST_REPORT_END");
}

main().catch((error) => {
  console.error("HISTORICAL_BACKTEST_FAILED:", error?.stack || error?.message || String(error));
  process.exitCode = 1;
});
