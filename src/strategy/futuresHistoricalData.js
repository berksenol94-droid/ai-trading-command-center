import { calculateIndicators } from "../../server/indicators.js";
import { evaluateMarket, TIMEFRAMES } from "./scanner.js";
import { aggregateCandles } from "./backtest.js";

const API = "https://fapi.binance.com";
const INTERVAL_MS = Object.freeze({
  "1m": 60_000, "3m": 180_000, "5m": 300_000,
  "15m": 900_000, "30m": 1_800_000, "1h": 3_600_000,
  "2h": 7_200_000, "4h": 14_400_000, "6h": 21_600_000,
  "8h": 28_800_000, "12h": 43_200_000, "1d": 86_400_000
});
const DEFAULT_SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "WIFUSDT"];
const finite = (value) => typeof value === "number" && Number.isFinite(value);
const parseFiniteNumber = (value) => {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

/**
 * Normalize public USDⓈ-M funding settlement rows without JavaScript's
 * null/boolean-to-number coercions. A settlement is usable only when its
 * timestamp, rate and associated historical mark price are all explicit.
 */
export function normalizeFundingSettlementRows(rows, { startTime = -Infinity, endTime = Infinity } = {}) {
  if (!Array.isArray(rows)) return [];
  const byTime = new Map();
  for (const row of rows) {
    const fundingTime = parseFiniteNumber(row?.fundingTime);
    const fundingRate = parseFiniteNumber(row?.fundingRate);
    const markPrice = parseFiniteNumber(row?.markPrice);
    if (!Number.isSafeInteger(fundingTime) || fundingTime <= 0 ||
        fundingTime < startTime || fundingTime > endTime ||
        fundingRate === null || markPrice === null || markPrice <= 0) continue;
    byTime.set(fundingTime, { fundingTime, fundingRate, markPrice });
  }
  return [...byTime.values()].sort((a, b) => a.fundingTime - b.fundingTime);
}

export function isValidFuturesCandle(candle, intervalMs, now = Infinity) {
  if (!candle || ![candle.openTime, candle.closeTime, candle.open, candle.high,
    candle.low, candle.close, candle.volume].every(finite)) return false;
  return Number.isSafeInteger(candle.openTime) &&
    Number.isSafeInteger(candle.closeTime) &&
    candle.openTime >= 0 && candle.closeTime > candle.openTime &&
    candle.open > 0 && candle.high > 0 && candle.low > 0 && candle.close > 0 &&
    candle.high >= Math.max(candle.open, candle.close, candle.low) &&
    candle.low <= Math.min(candle.open, candle.close, candle.high) &&
    candle.volume >= 0 &&
    (intervalMs == null || (candle.openTime % intervalMs === 0 &&
      candle.closeTime === candle.openTime + intervalMs - 1)) &&
    candle.closeTime < now;
}

export function normalizeFuturesKlineRow(row, intervalMs) {
  if (!Array.isArray(row) || row.length < 7) return null;
  const values = row.slice(0, 7).map(parseFiniteNumber);
  if (values.some((value) => value === null)) return null;
  const [openTime, open, high, low, close, volume, closeTime] = values;
  const candle = { openTime, open, high, low, close, volume, closeTime };
  if (!isValidFuturesCandle(candle, intervalMs)) return null;
  return candle;
}

function coverageFor(candles, startTime, endTime, intervalMs) {
  const firstOpen = Math.ceil(startTime / intervalMs) * intervalMs;
  const lastOpen = Math.floor((endTime - intervalMs + 1) / intervalMs) * intervalMs;
  const expected = lastOpen >= firstOpen ? Math.floor((lastOpen - firstOpen) / intervalMs) + 1 : 0;
  const byOpen = new Set(candles.map((item) => item.openTime));
  const missing = [];
  for (let openTime = firstOpen; openTime <= lastOpen; openTime += intervalMs) {
    if (!byOpen.has(openTime)) missing.push(openTime);
  }
  return {
    expectedCandles: expected,
    receivedCandles: candles.length,
    coveragePct: expected ? Number((candles.length / expected * 100).toFixed(4)) : 100,
    missingCandles: missing.length,
    firstMissingOpenTime: missing[0] ?? null
  };
}

async function getJsonValue(fetchImpl, url) {
  const response = await fetchImpl(url, { method: "GET", headers: { accept: "application/json" } });
  if (!response?.ok) {
    const detail = response ? " HTTP " + response.status : "";
    throw new Error("Binance USDⓈ-M historical endpoint failed:" + detail);
  }
  return response.json();
}

async function getJson(fetchImpl, url) {
  const data = await getJsonValue(fetchImpl, url);
  if (!Array.isArray(data)) throw new Error("Binance USDⓈ-M historical response was not an array.");
  return data;
}

function parseContractInfo(exchangeInfo, symbols) {
  const records = new Map((exchangeInfo?.symbols || []).map((item) => [item.symbol, item]));
  const result = {};
  for (const symbol of symbols) {
    const item = records.get(symbol);
    if (!item || item.status !== "TRADING" || item.contractType !== "PERPETUAL" ||
        item.quoteAsset !== "USDT" || item.marginAsset !== "USDT") {
      throw new Error(symbol + " is not an active Binance USDⓈ-M USDT perpetual contract.");
    }
    const filters = Object.fromEntries((item.filters || []).map((filter) => [filter.filterType, filter]));
    const marketLot = filters.MARKET_LOT_SIZE;
    const lot = marketLot && Number(marketLot.stepSize) > 0 ? marketLot : filters.LOT_SIZE;
    const notional = filters.NOTIONAL?.minNotional ?? filters.MIN_NOTIONAL?.notional;
    const tickSize = parseFiniteNumber(filters.PRICE_FILTER?.tickSize);
    const stepSize = parseFiniteNumber(lot?.stepSize);
    const minQty = parseFiniteNumber(lot?.minQty);
    const minNotional = parseFiniteNumber(notional);
    const maxQty = parseFiniteNumber(lot?.maxQty);
    if (![tickSize, stepSize, minQty, maxQty, minNotional].every((value) => Number.isFinite(value) && value > 0) || maxQty < minQty) {
      throw new Error(symbol + " has incomplete exchange order filters.");
    }
    result[symbol] = {
      contractType: item.contractType,
      quoteAsset: item.quoteAsset,
      marginAsset: item.marginAsset,
      tickSize, stepSize, minQty,
      maxQty,
      minNotional
    };
  }
  return result;
}

async function fetchKlines({ fetchImpl, baseUrl, symbol, interval, startTime, endTime, limit, endpoint }) {
  const intervalMs = INTERVAL_MS[interval];
  const byOpen = new Map();
  let cursor = startTime;
  let pages = 0;
  while (cursor <= endTime) {
    const url = new URL(endpoint, baseUrl);
    url.search = new URLSearchParams({
      symbol, interval, startTime: String(cursor), endTime: String(endTime), limit: String(limit)
    }).toString();
    const rows = await getJson(fetchImpl, url.toString());
    pages += 1;
    if (!rows.length) break;
    let lastOpen = cursor - 1;
    for (const row of rows) {
      const candle = normalizeFuturesKlineRow(row, intervalMs);
      if (!candle || candle.openTime < startTime || candle.openTime > endTime ||
          candle.openTime % intervalMs !== 0 || candle.closeTime !== candle.openTime + intervalMs - 1 ||
          candle.closeTime > endTime) continue;
      byOpen.set(candle.openTime, candle);
      lastOpen = Math.max(lastOpen, candle.openTime);
    }
    const maxReturnedOpen = rows.reduce((max, row) => Math.max(max, Number(row?.[0]) || 0), lastOpen);
    if (maxReturnedOpen < cursor || rows.length < limit) break;
    cursor = maxReturnedOpen + intervalMs;
    if (pages > 10_000) throw new Error("Historical candle pagination exceeded its safety limit.");
  }
  const candles = [...byOpen.values()].sort((a, b) => a.openTime - b.openTime);
  return { candles, pages, coverage: coverageFor(candles, startTime, endTime, intervalMs) };
}

async function fetchFunding({ fetchImpl, baseUrl, symbol, startTime, endTime, limit }) {
  const byTime = new Map();
  let cursor = startTime;
  let pages = 0;
  while (cursor <= endTime) {
    const url = new URL("/fapi/v1/fundingRate", baseUrl);
    url.search = new URLSearchParams({
      symbol, startTime: String(cursor), endTime: String(endTime), limit: String(limit)
    }).toString();
    const rows = await getJson(fetchImpl, url.toString());
    pages += 1;
    if (!rows.length) break;
    let maxTime = cursor - 1;
    for (const row of rows) {
      const fundingTime = parseFiniteNumber(row?.fundingTime);
      const fundingRate = parseFiniteNumber(row?.fundingRate);
      const markPrice = parseFiniteNumber(row?.markPrice);
      if (!finite(fundingTime) || !Number.isInteger(fundingTime) ||
          !finite(fundingRate) || !finite(markPrice) || markPrice <= 0 ||
          fundingTime < startTime || fundingTime > endTime) continue;
      byTime.set(fundingTime, { fundingTime, fundingRate, markPrice });
      maxTime = Math.max(maxTime, fundingTime);
    }
    if (maxTime < cursor || rows.length < limit) break;
    cursor = maxTime + 1;
    if (pages > 10_000) throw new Error("Funding pagination exceeded its safety limit.");
  }
  return { rows: [...byTime.values()].sort((a, b) => a.fundingTime - b.fundingTime), pages };
}

/**
 * Downloads public USDⓈ-M historical contract candles, mark-price candles and
 * funding settlements. No credentials or private endpoints are used.
 * startTime/endTime are inclusive UTC milliseconds and should describe a
 * completed historical window.
 */
export async function fetchFuturesHistoricalData({
  symbols = DEFAULT_SYMBOLS,
  startTime,
  endTime,
  interval = "5m",
  fetchImpl = globalThis.fetch,
  baseUrl = API,
  candleLimit = 1500,
  fundingLimit = 1000,
  minCoveragePct = 99.5,
  includeMarkPrice = true
} = {}) {
  const intervalMs = INTERVAL_MS[interval];
  if (!intervalMs) throw new Error("Unsupported Binance Futures candle interval.");
  if (!Array.isArray(symbols) || !symbols.length ||
      symbols.some((symbol) => !/^[A-Z0-9]{3,20}USDT$/.test(symbol))) {
    throw new Error("Only explicit USDT-margined perpetual-style symbols are accepted.");
  }
  if (!finite(startTime) || !finite(endTime) || startTime < 0 || endTime <= startTime) {
    throw new Error("A valid inclusive historical time range is required.");
  }
  if (typeof fetchImpl !== "function") throw new Error("A fetch implementation is required.");
  if (!finite(minCoveragePct) || minCoveragePct < 95 || minCoveragePct > 100) {
    throw new Error("Minimum historical coverage must be between 95 and 100 percent.");
  }
  if (!Number.isInteger(candleLimit) || candleLimit < 1 || candleLimit > 1500 ||
      !Number.isInteger(fundingLimit) || fundingLimit < 1 || fundingLimit > 1000) {
    throw new Error("Binance page limits are outside the public endpoint limits.");
  }
  const uniqueSymbols = [...new Set(symbols)];
  const exchangeInfo = await getJsonValue(fetchImpl, new URL("/fapi/v1/exchangeInfo", baseUrl).toString());
  const contractInfoBySymbol = parseContractInfo(exchangeInfo, uniqueSymbols);
  const result = await Promise.all(uniqueSymbols.map(async (symbol) => {
    const [contract, mark, funding] = await Promise.all([
      fetchKlines({ fetchImpl, baseUrl, symbol, interval, startTime, endTime, limit: candleLimit, endpoint: "/fapi/v1/klines" }),
      includeMarkPrice
        ? fetchKlines({ fetchImpl, baseUrl, symbol, interval, startTime, endTime, limit: candleLimit, endpoint: "/fapi/v1/markPriceKlines" })
        : Promise.resolve({ candles: [], pages: 0, coverage: null }),
      fetchFunding({ fetchImpl, baseUrl, symbol, startTime, endTime, limit: fundingLimit })
    ]);
    if (contract.coverage.coveragePct < minCoveragePct) {
      throw new Error(symbol + " contract candle coverage is " + contract.coverage.coveragePct +
        "%; required " + minCoveragePct + "%.");
    }
    if (includeMarkPrice && mark.coverage.coveragePct < minCoveragePct) {
      throw new Error(symbol + " mark-price candle coverage is " + mark.coverage.coveragePct +
        "%; required " + minCoveragePct + "%.");
    }
    return [symbol, {
      candles: contract.candles,
      markPriceCandles: mark.candles,
      funding: funding.rows,
      coverage: {
        contract: contract.coverage,
        markPrice: mark.coverage,
        fundingRows: funding.rows.length
      },
      pages: { contract: contract.pages, markPrice: mark.pages, funding: funding.pages }
    }];
  }));
  const bySymbol = Object.fromEntries(result);
  return {
    source: "BINANCE_USDM_PUBLIC_HISTORICAL",
    interval,
    startTime,
    endTime,
    symbols: uniqueSymbols,
    candlesBySymbol: Object.fromEntries(Object.entries(bySymbol).map(([s, v]) => [s, v.candles])),
    markPriceCandlesBySymbol: Object.fromEntries(Object.entries(bySymbol).map(([s, v]) => [s, v.markPriceCandles])),
    fundingBySymbol: Object.fromEntries(Object.entries(bySymbol).map(([s, v]) => [s, v.funding])),
    contractInfoBySymbol,
    coverageBySymbol: Object.fromEntries(Object.entries(bySymbol).map(([s, v]) => [s, v.coverage])),
    pagesBySymbol: Object.fromEntries(Object.entries(bySymbol).map(([s, v]) => [s, v.pages]))
  };
}

/**
 * Rebuilds the live scanner's deterministic LONG/SHORT decisions from strictly
 * closed historical candles. Higher timeframes are aggregated from 5m bars and
 * only candles whose closeTime is <= the decision candle are supplied.
 */
export function buildFuturesHistoricalSignals({
  candlesBySymbol,
  threshold = 65,
  allowShort = true
} = {}) {
  const signalsBySymbol = {};
  const diagnosticsBySymbol = {};
  for (const [symbol, input] of Object.entries(candlesBySymbol || {})) {
    const fiveByOpen = new Map();
    for (const bar of input || []) {
      if (isValidFuturesCandle(bar, INTERVAL_MS["5m"])) fiveByOpen.set(bar.openTime, bar);
    }
    const five = [...fiveByOpen.values()].sort((a, b) => a.openTime - b.openTime);
    const frames = {
      "15m": aggregateCandles(five, 15),
      "1h": aggregateCandles(five, 60),
      "4h": aggregateCandles(five, 240)
    };
    const pointers = { "15m": 0, "1h": 0, "4h": 0 };
    const histories = { "5m": [], "15m": [], "1h": [], "4h": [] };
    const signals = [];
    let evaluated = 0, long = 0, short = 0, waits = 0;
    for (const candle of five) {
      histories["5m"].push(candle);
      for (const timeframe of ["15m", "1h", "4h"]) {
        while (pointers[timeframe] < frames[timeframe].length &&
          frames[timeframe][pointers[timeframe]].closeTime <= candle.closeTime) {
          histories[timeframe].push(frames[timeframe][pointers[timeframe]]);
          pointers[timeframe] += 1;
        }
      }
      const timeframes = Object.fromEntries(TIMEFRAMES.map((timeframe) => [
        timeframe, calculateIndicators(histories[timeframe].slice(-160))
      ]));
      const signal = evaluateMarket({ symbol, timeframes }, { threshold, allowShort });
      evaluated += 1;
      if (signal.decision === "LONG" && signal.tradePlan) { long += 1; signals.push({ ...signal, signalCandleCloseTime: candle.closeTime }); }
      else if (signal.decision === "SHORT" && signal.tradePlan) { short += 1; signals.push({ ...signal, signalCandleCloseTime: candle.closeTime }); }
      else waits += 1;
    }
    signalsBySymbol[symbol] = signals;
    diagnosticsBySymbol[symbol] = { candles: five.length, evaluated, long, short, waits };
  }
  return { signalsBySymbol, diagnosticsBySymbol, signalModel: "DETERMINISTIC_MULTI_TIMEFRAME_CLOSED_CANDLE" };
}

export { DEFAULT_SYMBOLS as FUTURES_HISTORICAL_DEFAULT_SYMBOLS, INTERVAL_MS as FUTURES_INTERVAL_MS };
