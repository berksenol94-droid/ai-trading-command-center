import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { calculateIndicators } from "../server/indicators.js";
import { evaluateMarket } from "./strategy/scanner.js";
import { analyzeDailyStructure } from "./strategy/dailyStructure.js";
import { createPaperState, getPaperMetrics, processPaperSnapshot, closePaperPosition } from "./strategy/paperTrading.js";
import { runBacktest as runHistoricalBacktest, DAY_MS } from "./strategy/backtest.js";
import { evaluateMarketWithDerivatives, DERIVATIVE_PERIOD_MS } from "./strategy/derivativesIntelligence.js";

const SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "WIFUSDT"];
const BACKTEST_SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT"];
const formatCompact = (value) => value == null || !Number.isFinite(value)
  ? "—"
  : new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 }).format(value);
const percent = (value, digits = 2) => value == null || !Number.isFinite(value)
  ? "—"
  : (value > 0 ? "+" : "") + currency(value, digits) + "%";
const providerStatusLabel = (status) => ({
  CONNECTED: "BAĞLI",
  NEEDS_API_KEY: "API ANAHTARI GEREKLİ",
  ERROR: "HATA",
  NO_MATCHING_MARKETS: "EŞLEŞEN PİYASA YOK",
  LOADING: "YÜKLENİYOR"
}[status] || "BİLİNMİYOR");
const currency = (value, digits = 2) =>
  value == null || !Number.isFinite(value) ? "—"
    : new Intl.NumberFormat("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
const dateLabel = (value) => new Date(value).toLocaleString("tr-TR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

async function fetchBinanceDepthSnapshot(symbol) {
  const url = new URL("https://fapi.binance.com/fapi/v1/depth");
  url.searchParams.set("symbol", symbol);
  url.searchParams.set("limit", "20");
  const response = await fetch(url);
  if (!response.ok) throw new Error("Binance depth " + symbol + " HTTP " + response.status);
  const payload = await response.json();
  const bids = (payload.bids || []).slice(0, 10).map(([price, quantity]) => [Number(price), Number(quantity)]);
  const asks = (payload.asks || []).slice(0, 10).map(([price, quantity]) => [Number(price), Number(quantity)]);
  if (!bids.length || !asks.length || ![...bids, ...asks].every(([price, quantity]) =>
    Number.isFinite(price) && price > 0 && Number.isFinite(quantity) && quantity > 0
  )) throw new Error("Binance depth " + symbol + " geçersiz.");
  const bestBid = Math.max(...bids.map(([price]) => price));
  const bestAsk = Math.min(...asks.map(([price]) => price));
  if (!(bestAsk > bestBid)) throw new Error("Binance depth " + symbol + " crossed/invalid book.");
  const bidDepth10Usd = bids.reduce((sum, [price, quantity]) => sum + price * quantity, 0);
  const askDepth10Usd = asks.reduce((sum, [price, quantity]) => sum + price * quantity, 0);
  const total = bidDepth10Usd + askDepth10Usd;
  return {
    bestBid,
    bestAsk,
    spreadPct: ((bestAsk - bestBid) / ((bestAsk + bestBid) / 2)) * 100,
    bidDepth10Usd,
    askDepth10Usd,
    depthImbalance: total > 0 ? (bidDepth10Usd - askDepth10Usd) / total : null,
    lastUpdateId: Number(payload.lastUpdateId),
    observedAt: Date.now()
  };
}

async function fetchBinanceHistory(path, symbol, startTime, endTime, period, limit) {
  const url = new URL("https://fapi.binance.com" + path);
  url.searchParams.set("symbol", symbol);
  url.searchParams.set("startTime", String(startTime));
  url.searchParams.set("endTime", String(endTime));
  url.searchParams.set("limit", String(limit));
  if (period) url.searchParams.set("period", period);
  const response = await fetch(url);
  if (!response.ok) throw new Error("Binance türev verisi " + path + " " + symbol + " HTTP " + response.status);
  const payload = await response.json();
  if (!Array.isArray(payload)) throw new Error(path + " " + symbol + " için beklenmeyen veri formatı.");
  return payload;
}

async function fetchHistoricalDerivatives(symbol, startTime, endTime) {
  const [openInterestRows, takerRows, ratioRows, fundingRows] = await Promise.all([
    fetchBinanceHistory("/futures/data/openInterestHist", symbol, startTime, endTime, "2h", 500),
    fetchBinanceHistory("/futures/data/takerlongshortRatio", symbol, startTime, endTime, "2h", 500),
    fetchBinanceHistory("/futures/data/globalLongShortAccountRatio", symbol, startTime, endTime, "2h", 500),
    fetchBinanceHistory("/fapi/v1/fundingRate", symbol, startTime, endTime, null, 1000)
  ]);
  const toNumber = (value) => {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  };
  const openInterest = openInterestRows.map((row) => ({
    timestamp: Number(row.timestamp),
    sumOpenInterest: toNumber(row.sumOpenInterest),
    sumOpenInterestValue: toNumber(row.sumOpenInterestValue)
  })).filter((row) => Number.isFinite(row.timestamp) && row.sumOpenInterestValue > 0)
    .sort((a, b) => a.timestamp - b.timestamp);
  const takerFlow = takerRows.map((row) => ({
    timestamp: Number(row.timestamp),
    availableAt: Number(row.timestamp) + DERIVATIVE_PERIOD_MS,
    buySellRatio: toNumber(row.buySellRatio),
    buyVol: toNumber(row.buyVol),
    sellVol: toNumber(row.sellVol)
  })).filter((row) => Number.isFinite(row.availableAt) && row.buySellRatio > 0)
    .sort((a, b) => a.availableAt - b.availableAt);
  const globalLongShort = ratioRows.map((row) => ({
    timestamp: Number(row.timestamp),
    longShortRatio: toNumber(row.longShortRatio),
    longAccount: toNumber(row.longAccount),
    shortAccount: toNumber(row.shortAccount)
  })).filter((row) => Number.isFinite(row.timestamp) && row.longShortRatio > 0)
    .sort((a, b) => a.timestamp - b.timestamp);
  const funding = fundingRows.map((row) => ({
    fundingTime: Number(row.fundingTime),
    fundingRate: toNumber(row.fundingRate),
    markPrice: toNumber(row.markPrice)
  })).filter((row) => Number.isFinite(row.fundingTime) && Number.isFinite(row.fundingRate))
    .sort((a, b) => a.fundingTime - b.fundingTime);

  if (openInterest.length < 200 || takerFlow.length < 200 || globalLongShort.length < 200 || funding.length < 10) {
    throw new Error(symbol + " türev verisi yetersiz. OI " + openInterest.length +
      ", taker " + takerFlow.length + ", long/short " + globalLongShort.length +
      ", funding " + funding.length + ". Testi eksik veriyle çalıştırmayacağım.");
  }
  return { openInterest, takerFlow, globalLongShort, funding };
}

async function fetchHistoricalCandles(symbol, startTime, endTime) {
  const candles = [];
  let cursor = startTime;
  let pages = 0;
  while (cursor <= endTime && pages < 20) {
    const url = new URL("https://fapi.binance.com/fapi/v1/klines");
    url.searchParams.set("symbol", symbol);
    url.searchParams.set("interval", "5m");
    url.searchParams.set("startTime", String(cursor));
    url.searchParams.set("endTime", String(endTime));
    url.searchParams.set("limit", "1500");
    const response = await fetch(url);
    if (!response.ok) throw new Error("Binance geçmiş veri " + symbol + " HTTP " + response.status);
    const rows = await response.json();
    if (!Array.isArray(rows)) throw new Error(symbol + " için geçmiş mum verisi geçersiz.");
    if (!rows.length) break;
    for (const row of rows) {
      const candle = {
        openTime: Number(row[0]), open: Number(row[1]), high: Number(row[2]),
        low: Number(row[3]), close: Number(row[4]), volume: Number(row[5]), closeTime: Number(row[6])
      };
      if (Object.values(candle).every(Number.isFinite) && candle.closeTime < Date.now()) candles.push(candle);
    }
    const next = Number(rows[rows.length - 1][0]) + 5 * 60 * 1000;
    if (!(next > cursor)) throw new Error(symbol + " geçmiş veri sayfalamasında ilerleme olmadı.");
    cursor = next;
    pages += 1;
    if (rows.length < 1500) break;
  }
  if (pages >= 20 && cursor <= endTime) throw new Error(symbol + " geçmiş veri indirme sayfa sınırına ulaştı.");
  const unique = new Map(candles.map((candle) => [candle.openTime, candle]));
  return [...unique.values()].sort((a, b) => a.openTime - b.openTime);
}

function PriceChart({ candles = [] }) {
  const points = useMemo(() => {
    const values = candles.map((candle) => candle.close).filter(Number.isFinite);
    if (values.length < 2) return "";
    const min = Math.min(...values); const max = Math.max(...values); const range = max - min || 1;
    return values.map((value, index) => {
      const x = (index / (values.length - 1)) * 100; const y = 5 + ((max - value) / range) * 90;
      return (index === 0 ? "M" : "L") + x.toFixed(2) + " " + y.toFixed(2);
    }).join(" ");
  }, [candles]);
  return <div className="chart-wrap"><svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="Son 5 dakikalık kapanmış mumların fiyat eğrisi"><defs><linearGradient id="chartFill" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="#4bd5bd" stopOpacity=".25" /><stop offset="100%" stopColor="#4bd5bd" stopOpacity="0" /></linearGradient></defs>{points && <path d={points + " L100 100 L0 100 Z"} fill="url(#chartFill)" />}{points && <path d={points} fill="none" stroke="#4bd5bd" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />}</svg><div className="chart-labels"><span>Geçmiş</span><span>Son kapanmış 5 dk mumları</span><span>Son mum</span></div></div>;
}
function Metric({ label, value, hint }) { return <div className="metric"><span className="metric-label">{label}</span><strong>{value}</strong>{hint && <small>{hint}</small>}</div>; }
function trendLabel(trend) { if (trend === "UP") return "Yukarı"; if (trend === "DOWN") return "Aşağı"; if (trend === "FLAT") return "Yatay"; return "Belirsiz"; }
function decisionLabel(decision) { return decision === "LONG" ? "ALIM ADAYI" : decision === "SHORT" ? "SATIŞ ADAYI" : "BEKLE"; }
function decisionClass(decision) { return decision === "LONG" ? "signal-long" : decision === "SHORT" ? "signal-short" : "signal-wait"; }

function App() {
  const [snapshot, setSnapshot] = useState(null);
  const [health, setHealth] = useState(null);
  const [accountTokenInput, setAccountTokenInput] = useState("");
  const [accountData, setAccountData] = useState(null);
  const [accountError, setAccountError] = useState("");
  const [accountLoading, setAccountLoading] = useState(false);
  const [intelligence, setIntelligence] = useState(null);
  const [intelligenceError, setIntelligenceError] = useState("");
  const [intelligenceLoading, setIntelligenceLoading] = useState(false);
  const [forwardLogInfo, setForwardLogInfo] = useState(() => {
    try {
      const records = JSON.parse(localStorage.getItem("ai-trading-intelligence-log-v1") || "[]");
      return { count: records.length, firstAt: records[0]?.timestamp || null, lastAt: records.at(-1)?.timestamp || null, error: "" };
    } catch {
      return { count: 0, firstAt: null, lastAt: null, error: "İleriye dönük test kaydı okunamadı." };
    }
  });
  const lastForwardLogSlot = useRef(-1);
  const [selectedSymbol, setSelectedSymbol] = useState("BTCUSDT");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [analysis, setAnalysis] = useState(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState("");
  const [paperState, setPaperState] = useState(() => {
    try { const saved = localStorage.getItem("ai-trading-paper-v1"); return saved ? JSON.parse(saved) : createPaperState(); }
    catch { return createPaperState(); }
  });
  const [paperStorageError, setPaperStorageError] = useState("");
  const [backtestLoading, setBacktestLoading] = useState(false);
  const [backtestError, setBacktestError] = useState("");
  const [backtestResult, setBacktestResult] = useState(null);
  const [derivativesBacktestResult, setDerivativesBacktestResult] = useState(null);
  const [leverageComparisonResults, setLeverageComparisonResults] = useState(null);
  const [storageReady] = useState(() => {
    try { const key = "__paper_storage_test__"; localStorage.setItem(key, "1"); localStorage.removeItem(key); return true; }
    catch { return false; }
  });

  const loadMarket = useCallback(async () => {
    setRefreshing(true);
    try {
      const timeframes = ["5m", "15m", "1h", "4h", "1d"];
      const symbols = await Promise.all(SYMBOLS.map(async (symbol) => {
        const [frames, binanceBook] = await Promise.all([
          Promise.all(timeframes.map(async (interval) => {
          const url = new URL("https://fapi.binance.com/fapi/v1/klines");
          url.searchParams.set("symbol", symbol);
          url.searchParams.set("interval", interval);
          url.searchParams.set("limit", "160");
          const response = await fetch(url);
          if (!response.ok) throw new Error("Binance " + symbol + " " + interval + " HTTP " + response.status);
          const rows = await response.json();
          if (!Array.isArray(rows)) throw new Error("Binance mum verisi beklenen formatta değil.");
          const now = Date.now();
          const candles = rows.map((row) => ({
            openTime: Number(row[0]), open: Number(row[1]), high: Number(row[2]),
            low: Number(row[3]), close: Number(row[4]), volume: Number(row[5]), closeTime: Number(row[6])
          })).filter((c) => Object.values(c).every(Number.isFinite) && c.open > 0 && c.high >= c.low && c.close > 0 && c.closeTime < now);
          if (candles.length < 55) throw new Error("Yetersiz kapanmış mum: " + symbol + " " + interval);
          return [interval, { indicators: calculateIndicators(candles), candles: candles.slice(-60) }];
          })),
          fetchBinanceDepthSnapshot(symbol).catch(() => null)
        ]);
        const framesByTime = Object.fromEntries(frames);
        const trend = (frame) => frame.ema20 == null || frame.ema50 == null ? "UNKNOWN" : frame.ema20 > frame.ema50 ? "UP" : frame.ema20 < frame.ema50 ? "DOWN" : "FLAT";
        return {
          symbol,
          price: framesByTime["5m"].indicators.price,
          trend1h: trend(framesByTime["1h"].indicators),
          trend4h: trend(framesByTime["4h"].indicators),
          indicators: framesByTime["15m"].indicators,
          candles: framesByTime["5m"].candles,
          binanceBook,
          dailyAnalysis: analyzeDailyStructure(framesByTime["1d"].candles),
          dailyCandles: framesByTime["1d"].candles,
          timeframes: Object.fromEntries(timeframes.filter((tf) => tf !== "1d").map((tf) => [tf, framesByTime[tf].indicators]))
        };
      }));
      const nextSignals = symbols.map((market) => evaluateMarket(market));
      setPaperState((previous) => processPaperSnapshot(previous, symbols, nextSignals, Date.now()));
      setSnapshot({
        source: "Binance USDⓈ-M public market data (browser connection, closed candles)",
        fetchedAt: new Date().toISOString(),
        symbols,
        safety: { mode: "PAPER_ONLY", privateAccountData: false, realOrdersEnabled: false }
      });
      setError("");
    } catch (err) { setError(err.message || "Binance public veri bağlantısı başarısız."); }
    finally { setLoading(false); setRefreshing(false); }
  }, []);
  const loadHealth = useCallback(async () => {
    try { const response = await fetch("/api/health"); if (response.ok) setHealth(await response.json()); }
    catch { setHealth(null); }
  }, []);
  const loadPrivateAccount = useCallback(async () => {
    setAccountLoading(true);
    try {
      const response = await fetch("/api/account/binance", { credentials: "same-origin", headers: { "Accept": "application/json" } });
      const payload = await response.json();
      if (!response.ok) { if (response.status !== 401) throw new Error(payload.message || "Binance hesabı okunamadı."); setAccountData(null); setAccountError(""); return; }
      setAccountData(payload);
      setAccountError("");
    } catch (err) {
      setAccountData(null);
      setAccountError(err.message || "Binance hesap bağlantısı kurulamadı.");
    } finally {
      setAccountLoading(false);
    }
  }, []);
  const connectPrivateAccount = useCallback(async () => {
    if (!accountTokenInput) return;
    setAccountLoading(true);
    setAccountError("");
    try {
      const response = await fetch("/api/account/session", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", "Accept": "application/json" },
        body: JSON.stringify({ accessToken: accountTokenInput })
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.message || "Hesap oturumu açılamadı.");
      setAccountTokenInput("");
      await loadPrivateAccount();
    } catch (err) {
      setAccountError(err.message || "Hesap oturumu açılamadı.");
      setAccountLoading(false);
    }
  }, [accountTokenInput, loadPrivateAccount]);
  const disconnectPrivateAccount = useCallback(async () => {
    try {
      await fetch("/api/account/session", { method: "DELETE", credentials: "same-origin" });
    } finally {
      setAccountData(null);
      setAccountError("");
    }
  }, []);
  useEffect(() => { if (health?.binanceReadOnlyAccountConfigured) loadPrivateAccount(); }, [health, loadPrivateAccount]);
  const loadIntelligence = useCallback(async () => {
    setIntelligenceLoading(true);
    try {
      const response = await fetch("/api/intelligence", { headers: { "Accept": "application/json" } });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.message || "Piyasa istihbaratı alınamadı.");
      setIntelligence(payload);
      setIntelligenceError("");
    } catch (err) {
      setIntelligenceError(err.message || "Piyasa istihbaratı bağlantısı başarısız.");
    } finally {
      setIntelligenceLoading(false);
    }
  }, []);
  useEffect(() => {
    try { localStorage.setItem("ai-trading-paper-v1", JSON.stringify(paperState)); setPaperStorageError(""); }
    catch { setPaperStorageError("Tarayıcı depolaması kullanılamıyor. Güvenlik için yeni paper işlemleri devre dışı bırakılmalıdır."); }
  }, [paperState]);
  useEffect(() => {
    loadMarket(); loadHealth(); loadIntelligence();
    const marketTimer = window.setInterval(() => { loadMarket(); loadHealth(); }, 30000);
    const intelligenceTimer = window.setInterval(() => { loadIntelligence(); }, 60000);
    return () => {
      window.clearInterval(marketTimer);
      window.clearInterval(intelligenceTimer);
    };
  }, [loadMarket, loadHealth, loadIntelligence]);
  useEffect(() => {
    if (!snapshot?.symbols?.length || !intelligence?.symbols) return;
    const now = Date.now();
    const slot = Math.floor(now / (5 * 60 * 1000));
    if (lastForwardLogSlot.current === slot) return;
    try {
      const previous = JSON.parse(localStorage.getItem("ai-trading-intelligence-log-v1") || "[]");
      if (!Array.isArray(previous)) throw new Error("İleri test kaydı biçimi bozuk.");
      const record = {
        timestamp: now,
        providers: {
          coingecko: intelligence.providers?.coingecko?.status || "UNKNOWN",
          coinmarketcap: intelligence.providers?.coinmarketcap?.status || "UNKNOWN",
          cryptoCom: intelligence.providers?.cryptoCom?.status || "UNKNOWN"
        },
        symbols: Object.fromEntries(SYMBOLS.map((symbol) => {
          const market = snapshot.symbols.find((item) => item.symbol === symbol);
          const item = intelligence.symbols[symbol] || {};
          const derivatives = item.coinmarketcap?.derivatives;
          const liquidations = item.coinmarketcap?.liquidations;
          return [symbol, {
            price: market?.price ?? null,
            binanceBook: market?.binanceBook ? {
              spreadPct: market.binanceBook.spreadPct,
              bidDepth10Usd: market.binanceBook.bidDepth10Usd,
              askDepth10Usd: market.binanceBook.askDepth10Usd,
              depthImbalance: market.binanceBook.depthImbalance
            } : null,
            coinGecko: item.coingecko ? {
              change24hPct: item.coingecko.change24hPct,
              volume24hUsd: item.coingecko.volume24hUsd
            } : null,
            coinMarketCap: {
              openInterest: derivatives?.openInterest ?? null,
              fundingRate: derivatives?.fundingRate ?? null,
              isBinance: derivatives?.isBinance ?? false,
              longLiquidations1hUsd: liquidations?.long1hUsd ?? null,
              shortLiquidations1hUsd: liquidations?.short1hUsd ?? null,
              longLiquidations24hUsd: liquidations?.long24hUsd ?? null,
              shortLiquidations24hUsd: liquidations?.short24hUsd ?? null
            },
            cryptoCom: item.cryptoCom ? {
              spreadPct: item.cryptoCom.spreadPct,
              depthImbalance: item.cryptoCom.depthImbalance
            } : null
          }];
        }))
      };
      const next = [...previous, record].slice(-2016);
      localStorage.setItem("ai-trading-intelligence-log-v1", JSON.stringify(next));
      lastForwardLogSlot.current = slot;
      setForwardLogInfo({
        count: next.length,
        firstAt: next[0]?.timestamp || null,
        lastAt: now,
        error: ""
      });
    } catch (err) {
      setForwardLogInfo((previous) => ({ ...previous, error: err.message || "İleri test verisi kaydedilemedi." }));
    }
  }, [snapshot, intelligence]);

  const selected = snapshot?.symbols?.find((item) => item.symbol === selectedSymbol);
  const radarResults = useMemo(() => (snapshot?.symbols || []).map((market) => evaluateMarket(market)), [snapshot]);
  const selectedSignal = radarResults.find((item) => item.symbol === selectedSymbol);
  const paperPrices = Object.fromEntries((snapshot?.symbols || []).map((market) => [market.symbol, market.price]));
  const paperMetrics = getPaperMetrics(paperState, paperPrices);
  const latestPaperRescan = paperState.events?.find((event) => event.type === "RESCAN") || null;
  const togglePaper = () => setPaperState((previous) => ({ ...previous, enabled: !previous.enabled }));
  const resetPaper = () => { if (window.confirm("Sanal bakiye, açık pozisyonlar ve işlem geçmişi sıfırlansın mı?")) setPaperState(createPaperState()); };
  const executeHistoricalBacktest = async () => {
    setBacktestLoading(true); setBacktestError(""); setBacktestResult(null); setDerivativesBacktestResult(null); setLeverageComparisonResults(null);
    try {
      const now = Date.now();
      const intervalMs = 5 * 60 * 1000;
      // Binance historical derivatives endpoints expose at most the latest 30 days.
      // Reserve an 8h OI warm-up plus a 15m safety margin inside that window so
      // every strategy is evaluated over the same fully-supported test interval.
      const derivativesStart = Math.ceil((now - 30 * DAY_MS + 15 * 60 * 1000) / intervalMs) * intervalMs;
      const testStart = derivativesStart + 8 * 60 * 60 * 1000;
      const downloadStart = Math.floor((testStart - 15 * DAY_MS) / intervalMs) * intervalMs;
      const endTime = now - 1;
      const entries = await Promise.all(BACKTEST_SYMBOLS.map(async (symbol) => [
        symbol,
        await fetchHistoricalCandles(symbol, downloadStart, endTime)
      ]));
      const derivativesEntries = await Promise.all(BACKTEST_SYMBOLS.map(async (symbol) => [
        symbol,
        await fetchHistoricalDerivatives(symbol, derivativesStart, endTime)
      ]));
      const candlesBySymbol = Object.fromEntries(entries);
      const derivativesBySymbol = Object.fromEntries(derivativesEntries);
      const counts = Object.values(candlesBySymbol).map((items) => items.length);
      if (counts.some((count) => count < 8000)) {
        throw new Error("30 günlük test ve indikatör ısınma süresi için yeterli 5 dakikalık mum alınamadı: " + counts.join(" / "));
      }
      // Both models see the same candles, fees, risk limits and test period.
      // Only the second model receives historical OI/funding/taker/long-short context.
      const baseline = runHistoricalBacktest({
        candlesBySymbol,
        startTime: testStart,
        endTime,
        settings: { startingBalance: 100 }
      });
      const leverageComparison = [3, 5, 10, 20].map((leverage) => {
        const result = runHistoricalBacktest({
          candlesBySymbol,
          startTime: testStart,
          endTime,
          settings: {
            startingBalance: 100,
            maxLeverage: leverage,
            targetLeverage: leverage,
            positionSizingMode: "FIXED_PER_POSITION_LEVERAGE"
          }
        });
        return {
          leverage,
          metrics: result.metrics,
          period: result.period,
          trades: result.trades.length,
          averageLeverage: result.trades.length ? result.trades.reduce((sum, trade) => sum + (trade.leverage || 0), 0) / result.trades.length : 0,
          peakLeverage: result.trades.reduce((peak, trade) => Math.max(peak, trade.leverage || 0), 0),
          averageStopRiskPct: result.trades.length ? result.trades.reduce((sum, trade) => sum + (trade.estimatedRiskPctOfEquity || 0), 0) / result.trades.length : 0
        };
      });

      const enhanced = runHistoricalBacktest({
        candlesBySymbol,
        derivativesBySymbol,
        evaluator: (market, context) => evaluateMarketWithDerivatives(market, context),
        startTime: testStart,
        endTime,
        settings: { startingBalance: 100 }
      });
      const downloadedCandles = Object.fromEntries(entries.map(([symbol, items]) => [symbol, items.length]));
      const downloadedDerivatives = Object.fromEntries(derivativesEntries.map(([symbol, data]) => [symbol, {
        openInterest: data.openInterest.length,
        takerFlow: data.takerFlow.length,
        globalLongShort: data.globalLongShort.length,
        funding: data.funding.length
      }]));
      setLeverageComparisonResults(leverageComparison);
      setBacktestResult({
        ...baseline,
        dataSource: "Binance USDⓈ-M Futures · 5m candles",
        downloadedCandles,
        downloadedDerivatives
      });
      setDerivativesBacktestResult({
        ...enhanced,
        dataSource: "Binance USDⓈ-M Futures · 5m + 2h derivatives history",
        downloadedCandles,
        downloadedDerivatives
      });
    } catch (err) {
      setBacktestError(err.message || "Geçmiş veri simülasyonu başarısız.");
    } finally {
      setBacktestLoading(false);
    }
  };
  const runAnalysis = async () => {
    setAiLoading(true); setAiError(""); setAnalysis(null);
    try {
      const response = await fetch("/api/ai/analyze", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
        symbol: selectedSymbol,
        market: selected,
        marketIntelligence: intelligence?.symbols?.[selectedSymbol] || null
      }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || "Gemini analizi başarısız.");
      setAnalysis(data);
    } catch (err) { setAiError(err.message || "Gemini bağlantı hatası."); }
    finally { setAiLoading(false); }
  };
  const updatedAt = snapshot?.fetchedAt ? new Intl.DateTimeFormat("tr-TR", { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date(snapshot.fetchedAt)) : "—";

  return <main className="app-shell">
    <header className="topbar"><div className="brand"><div className="brand-mark">A</div><div><div className="brand-name">TRADING COMMAND CENTER</div><div className="brand-subtitle">AI destekli piyasa analizi</div></div></div><div className="top-status"><span className="status-pill"><i className="pulse-dot" /> PUBLIC MARKET DATA</span><span className="status-pill paper-pill">PAPER MODE · LIVE OFF</span></div></header>
    <section className="hero"><div><div className="eyebrow">MARKET OVERVIEW / USDⓈ-M FUTURES</div><h1>Piyasa Komuta Merkezi</h1><p>Kapanmış mumlardan oluşan public piyasa verisini izle, teknik görünümü incele ve Gemini’den bağımsız piyasa yorumu al.</p></div><div className="hero-actions"><div className="updated">Son veri alımı <strong>{updatedAt}</strong></div><button className="secondary-button" onClick={() => loadMarket(true)} disabled={refreshing}>{refreshing ? "Yenileniyor…" : "↻ Veriyi yenile"}</button></div></section>
    <section className="safety-strip"><div className="safety-icon">✓</div><div><strong>Güvenli test modu</strong><span>Piyasa analizi public verilerle çalışır. İsteğe bağlı hesap paneli yalnızca Binance Futures bakiyesi ve açık pozisyonları salt okunur görüntüler. Uygulama gerçek emir, para transferi veya çekim yapmaz; paper işlemleri yalnızca sanal bakiyede çalışır.</span></div></section>
    <section className="panel account-panel">
      <div className="section-heading"><div><div className="eyebrow">BINANCE USDⓈ-M / PRIVATE READ-ONLY</div><h2>Gerçek hesap görünümü</h2></div><span className="status-pill paper-pill">EMİR GÖNDERME KAPALI</span></div>
      {!health?.binanceReadOnlyAccountConfigured ? <div className="notice">Binance hesap bağlantısı sunucu ortamında henüz yapılandırılmadı. API Key, Secret ve uygulama erişim anahtarı sunucunun gizli değişkenlerine eklenmeli.</div> : null}
      {!accountData ? <div className="account-login">
        <p>Bu oturum anahtarı yalnızca bu panelin 15 dakikalık güvenli oturumunu açar. Binance API Secret'ını buraya yazma.</p>
        <div className="ai-controls"><input aria-label="Uygulama hesap erişim anahtarı" type="password" autoComplete="off" placeholder="Uygulama erişim anahtarı" value={accountTokenInput} onChange={(event) => setAccountTokenInput(event.target.value)} /><button className="primary-button" onClick={connectPrivateAccount} disabled={!accountTokenInput || accountLoading || !health?.binanceReadOnlyAccountConfigured}>{accountLoading ? "Bağlanıyor…" : "Hesabı görüntüle"}</button></div>
      </div> : <div>
        <div className="paper-metrics">
          <Metric label="USDT CÜZDAN BAKİYESİ" value={currency(accountData.account.walletBalance, 2) + " USDT"} />
          <Metric label="KULLANILABİLİR BAKİYE" value={currency(accountData.account.availableBalance, 2) + " USDT"} />
          <Metric label="CROSS WALLET" value={currency(accountData.account.crossWalletBalance, 2) + " USDT"} />
          <Metric label="GERÇEKLEŞMEMİŞ PNL" value={currency(accountData.account.unrealizedProfit, 2) + " USDT"} />
        </div>
        <div className="paper-subheading"><strong>Açık Futures pozisyonları</strong><span>{accountData.account.positions.length} pozisyon</span></div>
        {accountData.account.positions.length ? <div className="paper-table-wrap"><table className="paper-table"><thead><tr><th>Sembol</th><th>Yön</th><th>Miktar</th><th>Giriş</th><th>Mark</th><th>Likidasyon</th><th>Kaldıraç</th><th>UPNL</th></tr></thead><tbody>{accountData.account.positions.map((position) => <tr key={position.symbol}><td>{position.symbol}</td><td>{position.side}</td><td>{currency(position.quantity, 5)}</td><td>{currency(position.entryPrice, 4)}</td><td>{currency(position.markPrice, 4)}</td><td>{currency(position.liquidationPrice, 4)}</td><td>{position.leverage}x</td><td>{currency(position.unrealizedPnl, 3)}</td></tr>)}</tbody></table></div> : <div className="empty-state">Açık Futures pozisyonu bulunmuyor.</div>}
        <div className="account-actions"><span>Son güncelleme: {new Date(accountData.fetchedAt).toLocaleString("tr-TR")}</span><button className="secondary-button" onClick={loadPrivateAccount} disabled={accountLoading}>Yenile</button><button className="secondary-button" onClick={disconnectPrivateAccount}>Oturumu kapat</button></div>
      </div>}
      {accountError && <div className="alert error-alert">{accountError}</div>}
      <div className="paper-safety-note">Bu bölüm yalnızca gerçek hesap verisini okur. API anahtarında yalnızca Enable Reading izni açık olmalı; Futures Trading, transfer ve çekim izinleri kapalı kalmalı. Bu panel gerçek emir gönderemez.</div>
    </section>
    {error && <div className="alert error-alert"><strong>Veri bağlantısı kurulamadı:</strong> {error}</div>}
    <section className="section-block"><div className="section-heading"><div><div className="eyebrow">WATCHLIST</div><h2>Takip edilen piyasalar</h2></div><span className="muted">{snapshot?.source || "Binance public API"}</span></div><div className="market-grid">{SYMBOLS.map((symbol) => {
      const item = snapshot?.symbols?.find((entry) => entry.symbol === symbol); const active = selectedSymbol === symbol;
      return <button key={symbol} className={"market-card" + (active ? " active" : "")} onClick={() => { setSelectedSymbol(symbol); setAnalysis(null); setAiError(""); }}>
        <div className="card-top"><span className="coin-symbol">{symbol.replace("USDT", "")}<small>/ USDT</small></span><span className="select-mark">{active ? "●" : "○"}</span></div>
        <strong className="market-price">{item ? currency(item.price, item.price < 10 ? 4 : 2) : loading ? "Yükleniyor…" : "—"}</strong>
        <div className="card-bottom"><span>1s trend</span><span className={"trend " + (item?.trend1h === "UP" ? "up" : item?.trend1h === "DOWN" ? "down" : "")}>{item ? trendLabel(item.trend1h) : "—"}</span></div>
      </button>;
    })}</div></section>
    <section className="section-block intelligence-section">
      <div className="section-heading">
        <div><div className="eyebrow">CROSS-MARKET INTELLIGENCE</div><h2>Piyasa istihbaratı</h2></div>
        <div className="hero-actions">
          <span className="muted">{intelligence?.generatedAt ? "Son kontrol " + new Date(intelligence.generatedAt).toLocaleTimeString("tr-TR") : intelligenceLoading ? "Veriler yükleniyor…" : "Veri bekleniyor"}</span>
          <button className="secondary-button" onClick={loadIntelligence} disabled={intelligenceLoading}>{intelligenceLoading ? "Yükleniyor…" : "↻ İstihbaratı yenile"}</button>
        </div>
      </div>
      <div className="provider-status-row">
        {[
          ["CoinGecko", intelligence?.providers?.coingecko?.status],
          ["CoinMarketCap", intelligence?.providers?.coinmarketcap?.status],
          ["Crypto.com", intelligence?.providers?.cryptoCom?.status]
        ].map(([name, status]) => <div className="provider-status" key={name}><span>{name}</span><b className={"provider-state " + (status === "CONNECTED" ? "connected" : status === "NEEDS_API_KEY" ? "needs-key" : "provider-warn")}>{providerStatusLabel(status)}</b></div>)}
      </div>
      {intelligenceError && <div className="alert error-alert">{intelligenceError}</div>}
      <div className="intel-table-wrap">
        <table className="intel-table">
          <thead><tr><th>Varlık</th><th>CoinGecko · 24s değişim</th><th>Global hacim</th><th>CMC · Binance OI</th><th>Funding</th><th>Likidasyon · 1s (Long / Short)</th><th>Crypto.com · Emir baskısı</th><th>Binance · Emir baskısı</th></tr></thead>
          <tbody>{SYMBOLS.map((symbol) => {
            const liveMarket = snapshot?.symbols?.find((candidate) => candidate.symbol === symbol);
            const item = intelligence?.symbols?.[symbol];
            const cg = item?.coingecko;
            const cmc = item?.coinmarketcap;
            const derivatives = cmc?.derivatives;
            const liquidation = cmc?.liquidations;
            const book = item?.cryptoCom;
            return <tr key={symbol}>
              <td><strong>{symbol.replace("USDT", "")}</strong></td>
              <td className={cg?.change24hPct > 0 ? "positive" : cg?.change24hPct < 0 ? "negative" : ""}>{percent(cg?.change24hPct)}</td>
              <td>{cg?.volume24hUsd == null ? "—" : "$" + formatCompact(cg.volume24hUsd)}</td>
              <td><span>{derivatives?.openInterest == null ? "—" : "$" + formatCompact(derivatives.openInterest)}</span><small>{derivatives?.exchange ? derivatives.exchange + (derivatives.isBinance ? " · Binance" : " · diğer borsa") : cmc?.derivatives === null ? "Binance perpetual eşleşmesi yok" : "CMC verisi bekleniyor"}</small></td>
              <td>{derivatives?.fundingRate == null ? "—" : percent(derivatives.fundingRate * 100, 4)}</td>
              <td><span className="positive">{liquidation?.long1hUsd == null ? "—" : "$" + formatCompact(liquidation.long1hUsd)}</span><small className="negative">{liquidation?.short1hUsd == null ? "—" : "$" + formatCompact(liquidation.short1hUsd)}</small></td>
              <td><span className={book?.depthImbalance > 0 ? "positive" : book?.depthImbalance < 0 ? "negative" : ""}>{book?.depthImbalance == null ? "—" : percent(book.depthImbalance * 100, 1)}</span><small>{book?.spreadPct == null ? "Emir defteri yok" : "Spread " + percent(book.spreadPct, 3) + " · " + book.instrument}</small></td>
              <td><span className={liveMarket?.binanceBook?.depthImbalance > 0 ? "positive" : liveMarket?.binanceBook?.depthImbalance < 0 ? "negative" : ""}>{liveMarket?.binanceBook?.depthImbalance == null ? "—" : percent(liveMarket.binanceBook.depthImbalance * 100, 1)}</span><small>{liveMarket?.binanceBook?.spreadPct == null ? "Binance depth yok" : "Spread " + percent(liveMarket.binanceBook.spreadPct, 3) + " · 10 kademe"}</small></td>
            </tr>;
          })}</tbody>
        </table>
      </div>
      <div className="forward-test-status">
        <strong>İleriye dönük veri testi:</strong> {forwardLogInfo.count.toLocaleString("tr-TR")} / 2.016 kayıt
        {forwardLogInfo.firstAt && <small>Başlangıç {dateLabel(forwardLogInfo.firstAt)} · Son kayıt {dateLabel(forwardLogInfo.lastAt)}</small>}
        <small>Binance emir defteri, CoinGecko, CoinMarketCap likidasyon toplamları ve Crypto.com defteri 5 dakikada bir tarayıcı hafızasına kaydedilir. Kayıt yalnızca bu tarayıcıda tutulur; sayfa açık kalmalıdır.</small>
        {forwardLogInfo.error && <small className="negative">{forwardLogInfo.error}</small>}
      </div>
      <div className="intel-note">
        CoinGecko genel piyasa hacmi/değişimini, CoinMarketCap türev ve likidasyon verisini, Crypto.com kendi borsasının emir defterini sağlar. Crypto.com defteri Binance defteri değildir. Binance depth, Binance'ın kendi anlık emir defteri görüntüsüdür. Güncel emir defteri ve yuvarlanan likidasyon toplamları geçmişe dönük testte kullanılmaz; bu bölümde ileriye dönük olarak kaydedilir. API anahtarları eklenene kadar ilgili kaynaklar eksik görünebilir.
      </div>
    </section>
    <section className="section-block radar-section">
      <div className="section-heading"><div><div className="eyebrow">DETERMINISTIC STRATEGY SCANNER · v0.1.0</div><h2>Fırsat radarı</h2></div><span className="muted">Çoklu zaman dilimi · deneysel paper sinyali</span></div>
      <div className="radar-grid">{radarResults.length ? radarResults.map((signal) => (
        <button key={signal.symbol} className={"radar-card " + (selectedSymbol === signal.symbol ? "radar-active " : "") + decisionClass(signal.decision)} onClick={() => { setSelectedSymbol(signal.symbol); setAnalysis(null); setAiError(""); }}>
          <div className="radar-card-top"><strong>{signal.symbol.replace("USDT", "")}<small>/ USDT</small></strong><span className={"decision-chip " + decisionClass(signal.decision)}>{decisionLabel(signal.decision)}</span></div>
          <div className="score-line"><span>Sinyal skoru</span><strong>{signal.score > 0 ? "+" : ""}{signal.score}</strong></div>
          <div className="score-track"><i style={{ width: Math.min(100, Math.abs(signal.score)) + "%" }} /></div>
          <div className="radar-reason">{signal.reasons.slice(0, 3).join(" · ") || "Yeterli teyit yok."}</div>
          {signal.tradePlan && <div className="radar-levels"><span>Giriş <b>{currency(signal.tradePlan.entry, 2)}</b></span><span>Stop <b>{currency(signal.tradePlan.stop, 2)}</b></span><span>Hedef 1 <b>{currency(signal.tradePlan.target1, 2)}</b></span></div>}
          <small className="radar-status">{signal.status === "DATA_INCOMPLETE" ? "VERİ EKSİK" : "ARAŞTIRMA SİNYALİ · EMİR DEĞİL"}</small>
        </button>
      )) : <div className="empty-state">Radar için piyasa verileri bekleniyor…</div>}</div>
      <div className="radar-disclaimer">Bu tarayıcı teknik kurallara göre aday üretir; başarı oranı henüz ölçülmemiştir. İşlem açmaz, bakiye kullanmaz ve gerçek emir göndermez.</div>
    </section>
    {selectedSignal && <section className="panel signal-detail">
      <div className="section-heading"><div><div className="eyebrow">SELECTED STRATEGY OUTPUT</div><h2>{selectedSymbol} · Karar gerekçesi</h2></div><span className={"decision-chip " + decisionClass(selectedSignal.decision)}>{decisionLabel(selectedSignal.decision)}</span></div>
      {selected?.dailyAnalysis && <div className="signal-reasons"><strong>GÜNLÜK BTC / PİYASA YAPISI · {selected.dailyAnalysis.decision}</strong><div>{selected.dailyAnalysis.reasons.join(" · ")}</div>{selected.dailyAnalysis.metrics && <div>Günlük değişim {percent(selected.dailyAnalysis.metrics.dailyChangePct)} · Tepe-dip aralığı {percent(selected.dailyAnalysis.metrics.highLowRangePct)} · Hacim ortalaması x{currency(selected.dailyAnalysis.metrics.volumeRatio, 2)} · MACD histogram {currency(selected.dailyAnalysis.metrics.macdHistogram, 4)}</div>}<small>{selected.dailyAnalysis.note}</small></div>}
      <div className="signal-reasons">{selectedSignal.reasons.map((reason, index) => <div key={index}>{reason}</div>)}</div>
      <p className="signal-invalidation"><strong>Senaryo geçersizliği:</strong> {selectedSignal.invalidation}</p>
      {selectedSignal.tradePlan && <div className="plan-grid"><Metric label="REFERANS GİRİŞ" value={currency(selectedSignal.tradePlan.entry, 2)} /><Metric label="STOP REFERANSI" value={currency(selectedSignal.tradePlan.stop, 2)} /><Metric label="HEDEF 1" value={currency(selectedSignal.tradePlan.target1, 2)} /><Metric label="HEDEF 2" value={currency(selectedSignal.tradePlan.target2, 2)} /></div>}
    </section>}
    <section className="panel backtest-panel">
      <div className="section-heading"><div><div className="eyebrow">HISTORICAL STRATEGY VALIDATION</div><h2>Tarihsel strateji karşılaştırması</h2></div><span className="decision-chip signal-wait">SADECE SANAL TEST</span></div>
      <p className="paper-safety-note">İki model de Binance USDⓈ-M geçmiş 5 dakikalık mumlarında çalışır. B modeli ayrıca 2 saatlik OI, funding, taker alım/satım ve genel long/short hesap oranını kullanır. Sinyal kapanmış veride hesaplanır, giriş bir sonraki mumun açılışında simüle edilir. Komisyon, kayma, %0,5 risk, günlük %1,5 zarar kilidi ve 20x portföy tavanı uygulanır. Tarihsel gerçek likidasyon fiyat kümeleri Binance kamuya açık geçmiş API'sinde bulunmadığından bunlar gerçek fiyat seviyeleri gibi sunulmaz.</p>
      <div className="paper-toolbar"><div><strong>Test aralığı: Binance türev verisinin desteklediği ortak dönem</strong><small>Binance'in 30 günlük türev veri sınırı ve 8 saatlik indikatör/türev ısınması nedeniyle test yaklaşık 29 gün 16 saat sürer. Gerçek emir gönderilmez.</small></div><div className="paper-actions"><button className="primary-button" onClick={executeHistoricalBacktest} disabled={backtestLoading}>{backtestLoading ? "Geçmiş veriler alınıyor ve test ediliyor…" : "İki stratejiyi karşılaştır"}</button></div></div>
      {backtestError && <div className="alert error-alert">{backtestError}</div>}
      {backtestLoading && <div className="notice">BTC, ETH ve SOL için 5 dakikalık mumlar ile 2 saatlik OI, funding, taker ve global long/short geçmişi indiriliyor. İki strateji aynı veri üzerinde karşılaştırılıyor; sekmeyi kapatmayın.</div>}
      {leverageComparisonResults && <section className="model-comparison-section">
        <div className="paper-subheading"><strong>Pozisyon başına gerçek kaldıraç testi</strong><span>100 USDT başlangıç · Her pozisyon hedef kaldıraçla boyutlandırılır; risk sabit değildir</span></div>
        <div className="table-wrap"><table className="data-table">
          <thead><tr><th>Hedef kaldıraç</th><th>Ort. kullanılan</th><th>En yüksek</th><th>Ort. stop riski</th><th>Son bakiye</th><th>Net PnL</th><th>İşlem</th><th>Kazanma</th><th>Profit factor</th><th>Maks. düşüş</th></tr></thead>
          <tbody>{leverageComparisonResults.map((item) => <tr key={item.leverage}>
            <td><strong>{item.leverage}x</strong></td>
            <td>{currency(item.averageLeverage, 2)}x</td>
            <td>{currency(item.peakLeverage, 2)}x</td>
            <td>{currency(item.averageStopRiskPct, 2)}%</td>
            <td>{currency(item.metrics.endingBalance, 2)} USDT</td>
            <td>{(item.metrics.netPnl >= 0 ? "+" : "") + currency(item.metrics.netPnl, 2)} USDT</td>
            <td>{item.metrics.totalTrades}</td>
            <td>{currency(item.metrics.winRatePct, 1)}%</td>
            <td>{currency(item.metrics.profitFactor, 2)}</td>
            <td>{currency(item.metrics.maxDrawdownPct, 2)}%</td>
          </tr>)}</tbody>
        </table></div>
        <small>Aynı sinyal akışı ve mumlarla her pozisyonun nominal büyüklüğü özkaynak × hedef kaldıraç olarak hesaplanır. Stop riski kaldıraçla artar; %0,5 sabit risk kuralı bu tabloda uygulanmaz. Bakım marjı, fonlama ve borsa likidasyon motoru bu simülasyonda modellenmez; bu nedenle yüksek kaldıraç sonuçları likidasyon güvenliği olarak yorumlanamaz.</small>
      </section>}
      {backtestResult && <>
        <div className="analysis-meta">{backtestResult.dataSource} · {dateLabel(backtestResult.period.start)} – {dateLabel(backtestResult.period.end)} · Her varlıkta {backtestResult.period.candlesPerSymbol.toLocaleString("tr-TR")} ortak mum</div>
        <div className="analysis-meta">2 saatlik geçmiş: {Object.entries(derivativesBacktestResult?.derivativesData || {}).map(([symbol, rows]) => symbol.replace("USDT", "") + " OI " + rows.openInterestRows + " · Taker " + rows.takerFlowRows + " · L/S " + rows.globalLongShortRows + " · Funding " + rows.fundingRows).join(" | ")}</div>
        {derivativesBacktestResult && <div className="model-comparison-section">
          <div className="paper-subheading"><strong>Strateji karşılaştırması</strong><span>Aynı fiyat verisi · aynı risk · aynı maliyet</span></div>
          <div className="model-comparison">
            <div className="model-result">
              <div className="model-result-title">A · Teknik temel strateji</div>
              <div className="model-result-grid">
                <Metric label="TEST SONU BAKİYE" value={currency(backtestResult.metrics.endingBalance, 2) + " USDT"} />
                <Metric label="NET PNL" value={(backtestResult.metrics.netPnl >= 0 ? "+" : "") + currency(backtestResult.metrics.netPnl, 2) + " USDT"} />
                <Metric label="PROFIT FACTOR" value={currency(backtestResult.metrics.profitFactor, 2)} />
                <Metric label="MAKS. DÜŞÜŞ" value={currency(backtestResult.metrics.maxDrawdownPct, 2) + "%"} />
                <Metric label="İŞLEM" value={String(backtestResult.metrics.totalTrades)} />
                <Metric label="KAZANMA" value={currency(backtestResult.metrics.winRatePct, 1) + "%"} />
              </div>
            </div>
            <div className="model-result enhanced-result">
              <div className="model-result-title">B · Türev + kalabalık taraf filtresi</div>
              <div className="model-result-grid">
                <Metric label="TEST SONU BAKİYE" value={currency(derivativesBacktestResult.metrics.endingBalance, 2) + " USDT"} />
                <Metric label="NET PNL" value={(derivativesBacktestResult.metrics.netPnl >= 0 ? "+" : "") + currency(derivativesBacktestResult.metrics.netPnl, 2) + " USDT"} />
                <Metric label="PROFIT FACTOR" value={currency(derivativesBacktestResult.metrics.profitFactor, 2)} />
                <Metric label="MAKS. DÜŞÜŞ" value={currency(derivativesBacktestResult.metrics.maxDrawdownPct, 2) + "%"} />
                <Metric label="İŞLEM" value={String(derivativesBacktestResult.metrics.totalTrades)} />
                <Metric label="KAZANMA" value={currency(derivativesBacktestResult.metrics.winRatePct, 1) + "%"} />
              </div>
              <div className="model-diagnostics">
                <span>Teknik aday: <b>{derivativesBacktestResult.metrics.signalDiagnostics.technicalCandidates}</b></span>
                <span>Türev teyidi: <b className="positive">{derivativesBacktestResult.metrics.signalDiagnostics.derivativesConfirmed}</b></span>
                <span>Filtrelenen: <b>{derivativesBacktestResult.metrics.signalDiagnostics.derivativesFiltered}</b></span>
                <span>Eksik veri: <b>{derivativesBacktestResult.metrics.signalDiagnostics.derivativesDataIncomplete}</b></span>
              </div>
            </div>
          </div>
          <div className="paper-safety-note">B modeli, 2 saatlik tarihsel açık pozisyon, taker alım/satım hacmi ve global long/short hesap oranını; fonlama geçmişini de ek teyit olarak kullanır. Tüm veriler karar mumunun kapanışında mevcut olan son kayıttan alınır. Bu bir gerçek likidasyon fiyat haritası değildir; kalabalık taraf için tarihsel bir vekil (proxy) filtredir.</div>
        </div>}
        <div className="paper-metrics">
          <Metric label="BAŞLANGIÇ" value={currency(backtestResult.metrics.startingBalance, 2) + " USDT"} />
          <Metric label="TEST SONU BAKİYE" value={currency(backtestResult.metrics.endingBalance, 2) + " USDT"} />
          <Metric label="NET PNL" value={(backtestResult.metrics.netPnl >= 0 ? "+" : "") + currency(backtestResult.metrics.netPnl, 2) + " USDT"} />
          <Metric label="GETİRİ" value={currency(backtestResult.metrics.returnPct, 2) + "%"} />
          <Metric label="MAKS. DÜŞÜŞ" value={currency(backtestResult.metrics.maxDrawdownPct, 2) + "%"} />
          <Metric label="KAPANAN İŞLEM" value={String(backtestResult.metrics.totalTrades)} />
          <Metric label="KAZANMA ORANI" value={currency(backtestResult.metrics.winRatePct, 1) + "%"} />
          <Metric label="PROFIT FACTOR" value={backtestResult.metrics.profitFactor == null ? "—" : currency(backtestResult.metrics.profitFactor, 2)} />
          <Metric label="İŞLEM BAŞI BEKLENTİ" value={(backtestResult.metrics.expectancyPerTrade >= 0 ? "+" : "") + currency(backtestResult.metrics.expectancyPerTrade, 3) + " USDT"} />
          <Metric label="TOPLAM KOMİSYON" value={currency(backtestResult.metrics.estimatedFees, 3) + " USDT"} />
          <Metric label="TAHMİNİ KAYMA" value={currency(backtestResult.metrics.estimatedSlippage, 3) + " USDT"} />
          <Metric label="EN UZUN KAYIP SERİSİ" value={String(backtestResult.metrics.maxConsecutiveLosses)} />
        </div>
        <div className="paper-subheading"><strong>Yön bazında sonuç</strong><span>LONG / SHORT</span></div>
        <div className="paper-table-wrap"><table className="paper-table"><thead><tr><th>Yön</th><th>İşlem</th><th>Kazanma</th><th>Net PnL</th><th>Profit Factor</th></tr></thead><tbody>{Object.entries(backtestResult.metrics.bySide || {}).map(([side, item]) => <tr key={side}><td>{side}</td><td>{item.trades}</td><td>{currency(item.winRatePct, 1)}%</td><td className={item.netPnl >= 0 ? "positive" : "negative"}>{item.netPnl >= 0 ? "+" : ""}{currency(item.netPnl, 3)} USDT</td><td>{item.profitFactor == null ? "—" : currency(item.profitFactor, 2)}</td></tr>)}</tbody></table></div>
        <div className="paper-subheading"><strong>Çıkış nedenleri</strong><span>Hangi durumda kapanıyor?</span></div>
        <div className="paper-table-wrap"><table className="paper-table"><thead><tr><th>Çıkış türü</th><th>İşlem</th><th>Kazanma</th><th>Net PnL</th></tr></thead><tbody>{Object.entries(backtestResult.metrics.byExitReason || {}).map(([reason, item]) => <tr key={reason}><td>{reason}</td><td>{item.trades}</td><td>{currency(item.winRatePct, 1)}%</td><td className={item.netPnl >= 0 ? "positive" : "negative"}>{item.netPnl >= 0 ? "+" : ""}{currency(item.netPnl, 3)} USDT</td></tr>)}</tbody></table></div>
        <div className="paper-subheading"><strong>Sinyal puanı analizi</strong><span>Mutlak skor aralıkları</span></div>
        <div className="paper-table-wrap"><table className="paper-table"><thead><tr><th>Skor aralığı</th><th>İşlem</th><th>Kazanma</th><th>Net PnL</th><th>Profit Factor</th></tr></thead><tbody>{Object.entries(backtestResult.metrics.byScoreBand || {}).map(([band, item]) => <tr key={band}><td>{band}</td><td>{item.trades}</td><td>{currency(item.winRatePct, 1)}%</td><td className={item.netPnl >= 0 ? "positive" : "negative"}>{item.netPnl >= 0 ? "+" : ""}{currency(item.netPnl, 3)} USDT</td><td>{item.profitFactor == null ? "—" : currency(item.profitFactor, 2)}</td></tr>)}</tbody></table></div>
        <div className="paper-safety-note">Ortalama işlem süresi: {currency(backtestResult.metrics.averageDurationMinutes, 1)} dakika. Risk hesabı giriş/stop kayması ve iki yönlü komisyonu içerir. Stop boşluğu varsa, çıkış mumunun daha kötü açılış fiyatından varsayılır.</div>
        <div className="paper-subheading"><strong>Varlık bazında sonuç</strong><span>BTC / ETH / SOL</span></div>
        <div className="paper-table-wrap"><table className="paper-table"><thead><tr><th>Varlık</th><th>İşlem</th><th>Kazanma</th><th>Net PnL</th></tr></thead><tbody>{Object.entries(backtestResult.metrics.perSymbol).map(([symbol, item]) => <tr key={symbol}><td>{symbol}</td><td>{item.trades}</td><td>{currency(item.winRatePct, 1)}%</td><td className={item.netPnl >= 0 ? "positive" : "negative"}>{item.netPnl >= 0 ? "+" : ""}{currency(item.netPnl, 3)} USDT</td></tr>)}</tbody></table></div>
        <div className="paper-subheading"><strong>Son simülasyon işlemleri</strong><span>{backtestResult.trades.length} toplam kayıt</span></div>
        {backtestResult.trades.length ? <div className="paper-table-wrap"><table className="paper-table"><thead><tr><th>Zaman</th><th>Varlık</th><th>Yön</th><th>Giriş</th><th>Çıkış</th><th>Net PnL</th><th>Çıkış</th></tr></thead><tbody>{backtestResult.trades.slice(0, 20).map((trade) => <tr key={trade.id}><td>{dateLabel(trade.openedAt)}</td><td>{trade.symbol}</td><td>{trade.side}</td><td>{currency(trade.entryPrice, 2)}</td><td>{currency(trade.exitPrice, 2)}</td><td className={trade.netPnl >= 0 ? "positive" : "negative"}>{trade.netPnl >= 0 ? "+" : ""}{currency(trade.netPnl, 3)}</td><td>{trade.exitReason}</td></tr>)}</tbody></table></div> : <div className="empty-state paper-empty">Bu aralıkta strateji işlem üretmedi.</div>}
        <div className="paper-safety-note">İndirilen mum sayıları: {Object.entries(backtestResult.downloadedCandles).map(([symbol, count]) => symbol + " " + count.toLocaleString("tr-TR")).join(" · ")}. Bu geriye dönük testtir; gelecekteki performansı garanti etmez. Sonuç, stratejinin eşik ve maliyet varsayımlarına bağlıdır.</div>
      </>}
      {!backtestResult && !backtestLoading && !backtestError && <div className="empty-state paper-empty">Henüz geçmiş piyasa verisi üzerinde backtest çalıştırılmadı.</div>}
    </section>
    <section className="panel paper-panel">
      <div className="section-heading"><div><div className="eyebrow">SIMULATED EXECUTION ENGINE</div><h2>Paper trading masası</h2></div><span className="decision-chip signal-wait">GERÇEK PARA YOK</span></div>
      <div className="paper-toolbar"><div><strong>{paperState.enabled ? "OTOMATİK PAPER AÇIK" : "OTOMATİK PAPER KAPALI"}</strong><small>Yalnızca sanal bakiye · 100 USDT başlangıç · en fazla 2 açık pozisyon</small></div><div className="paper-actions"><button className={paperState.enabled ? "secondary-button danger-button" : "primary-button"} onClick={togglePaper} disabled={!storageReady || Boolean(paperStorageError)}>{paperState.enabled ? "Otomatiği durdur" : "Paper otomatiği başlat"}</button><button className="secondary-button" onClick={resetPaper}>Sıfırla</button></div></div>
      {!storageReady && <div className="alert error-alert">Bu tarayıcıda kalıcı yerel depolama kullanılamıyor. Paper otomatik giriş güvenlik için kapalı.</div>}
      {paperStorageError && <div className="alert error-alert">{paperStorageError}</div>}
      <div className="paper-metrics">
        <Metric label="SANAL BAKİYE" value={currency(paperMetrics.balance, 2) + " USDT"} />
        <Metric label="TOPLAM ÖZKAYNAK" value={currency(paperMetrics.equity, 2) + " USDT"} />
        <Metric label="GERÇEKLEŞEN PNL" value={(paperMetrics.realizedPnl >= 0 ? "+" : "") + currency(paperMetrics.realizedPnl, 2) + " USDT"} />
        <Metric label="AÇIK PNL" value={(paperMetrics.unrealizedPnl >= 0 ? "+" : "") + currency(paperMetrics.unrealizedPnl, 2) + " USDT"} />
        <Metric label="GETİRİ" value={currency(paperMetrics.returnPct, 2) + "%"} />
        <Metric label="DRAWDOWN" value={currency(paperMetrics.drawdownPct, 2) + "%"} />
        <Metric label="KAPANAN İŞLEM" value={String(paperMetrics.closedTrades)} />
        <Metric label="KAZANMA ORANI" value={currency(paperMetrics.winRate, 1) + "%"} />
        <Metric label="PROFIT FACTOR" value={paperMetrics.profitFactor == null ? "—" : currency(paperMetrics.profitFactor, 2)} hint="Brüt kâr / brüt zarar" />
        <Metric label="İŞLEM BEKLENTİSİ" value={paperMetrics.expectancy == null ? "—" : currency(paperMetrics.expectancy, 3) + " USDT"} hint="Kapanan işlem başına ortalama net sonuç" />
        <Metric label="ORT. KAZANÇ / KAYIP" value={paperMetrics.averageWin == null || paperMetrics.averageLoss == null ? "—" : currency(paperMetrics.averageWin, 3) + " / " + currency(paperMetrics.averageLoss, 3) + " USDT"} />
        <Metric label="EN İYİ / EN KÖTÜ" value={paperMetrics.bestTrade == null || paperMetrics.worstTrade == null ? "—" : currency(paperMetrics.bestTrade, 3) + " / " + currency(paperMetrics.worstTrade, 3) + " USDT"} />
      </div>
      <div className="paper-subheading"><strong>Açık sanal pozisyonlar</strong><span>{paperState.positions.length} / {Math.min(2, paperState.settings.maxOpenPositions)}</span></div>
      {paperState.positions.length ? <div className="paper-position-list">{paperState.positions.map((position) => {
        const mark = paperPrices[position.symbol] || position.lastPrice;
        const move = (mark - position.entry) * (position.side === "LONG" ? 1 : -1) * position.remainingQty;
        return <div className="paper-position" key={position.id}><div><strong>{position.symbol} · {position.side}</strong><small>{position.target1Done ? "TP1 alındı · stop girişte" : "İlk hedef bekleniyor"}</small></div><div><small>Giriş / Son</small><b>{currency(position.entry, 2)} / {currency(mark, 2)}</b></div><div><small>Kalan miktar</small><b>{currency(position.remainingQty, 5)}</b></div><div><small>Açık PnL</small><b className={move >= 0 ? "positive" : "negative"}>{move >= 0 ? "+" : ""}{currency(move, 3)} USDT</b></div><button className="secondary-button close-position" onClick={() => setPaperState((previous) => closePaperPosition(previous, position.symbol, paperPrices[position.symbol] || position.lastPrice))}>Pozisyonu kapat</button></div>;
      })}</div> : <div className="empty-state paper-empty">Açık sanal pozisyon yok. Otomatik paper motorunu açarsan teyitli sinyallerde sanal işlemler başlar.</div>}
      {latestPaperRescan && <div className="paper-safety-note"><strong>Sonraki fırsat takibi:</strong> {latestPaperRescan.message} Son çıkış: {latestPaperRescan.exitReason} · {latestPaperRescan.referencePrice ? currency(latestPaperRescan.referencePrice, 2) : "—"} USDT. Yeni giriş, yeni kapanmış mumda tekrar teyit edilir.</div>}
      <div className="paper-subheading"><strong>İşlem günlüğü</strong><span>Son 10 kayıt</span></div>
      {paperState.trades.length ? <div className="paper-table-wrap"><table className="paper-table"><thead><tr><th>Varlık</th><th>Yön</th><th>Giriş</th><th>Çıkış</th><th>Net PnL</th><th>Durum</th></tr></thead><tbody>{paperState.trades.slice(0,10).map((trade) => <tr key={trade.id}><td>{trade.symbol}</td><td>{trade.side}</td><td>{currency(trade.entryPrice,2)}</td><td>{trade.exitPrice ? currency(trade.exitPrice,2) : "—"}</td><td className={trade.netPnl >= 0 ? "positive" : "negative"}>{trade.netPnl >= 0 ? "+" : ""}{currency(trade.netPnl,3)}</td><td>{trade.status === "OPEN" ? "Açık" : trade.exitReason || "Kapalı"}</td></tr>)}</tbody></table></div> : <div className="empty-state paper-empty">Henüz paper işlem kaydı yok.</div>}
      <div className="paper-safety-note">Risk varsayılanları: işlem başına %0,5 özkaynak riski · günlük %1,5 kayıp kilidi · en fazla 20x simülasyon kaldıraç · giriş/çıkış komisyonu ve kayma varsayımı. Motor tarayıcı açıkken 30 saniyede bir piyasayı yeniden tarar; strateji yalnızca yeni kapanmış mumla sinyalini günceller. TP/STOP sonrası aynı mumda tekrar giriş yapmaz, sonraki yeni mumda LONG/SHORT fırsatlarını yeniden sıralar. Bu henüz 7/24 sunucu botu değildir.</div>
    </section>
    <section className="detail-layout">
      <div className="panel main-panel"><div className="section-heading compact"><div><div className="eyebrow">ASSET DETAIL / 5M</div><h2>{selectedSymbol.replace("USDT", "")}<span className="heading-muted"> / USDT</span></h2></div><span className="live-tag"><i className="pulse-dot" /> CLOSED CANDLES</span></div>
        {selected ? <><div className="price-line"><strong>{currency(selected.price, selected.price < 10 ? 4 : 2)}</strong><span>USDT</span></div><PriceChart candles={selected.candles} /><div className="metrics-grid">
          <Metric label="RSI · 14" value={currency(selected.indicators.rsi14, 1)} hint="15 dakikalık" /><Metric label="EMA · 20" value={currency(selected.indicators.ema20, selected.price < 10 ? 4 : 2)} /><Metric label="EMA · 50" value={currency(selected.indicators.ema50, selected.price < 10 ? 4 : 2)} /><Metric label="ATR · 14" value={currency(selected.indicators.atr14, selected.price < 10 ? 5 : 2)} /><Metric label="VWAP · 24" value={currency(selected.indicators.vwap24, selected.price < 10 ? 4 : 2)} /><Metric label="MACD" value={currency(selected.indicators.macd, 5)} />
        </div></> : <div className="empty-state">{loading ? "Piyasa verileri yükleniyor…" : "Gösterilecek veri bulunamadı."}</div>}
      </div>
      <div className="panel structure-panel"><div className="eyebrow">MULTI-TIMEFRAME STRUCTURE</div><h2>Zaman dilimi görünümü</h2>
        {selected ? <div className="timeframe-list">{["5m", "15m", "1h", "4h"].map((timeframe) => { const values = selected.timeframes[timeframe]; const trend = values.ema20 == null || values.ema50 == null ? "UNKNOWN" : values.ema20 > values.ema50 ? "UP" : values.ema20 < values.ema50 ? "DOWN" : "FLAT"; return <div className="timeframe-row" key={timeframe}><span className="timeframe-name">{timeframe}</span><span className={"trend trend-large " + (trend === "UP" ? "up" : trend === "DOWN" ? "down" : "")}>{trendLabel(trend)}</span><span className="timeframe-rsi">RSI {currency(values.rsi14, 1)}</span></div>; })}</div> : <div className="empty-state">Veri bekleniyor.</div>}
        <div className="levels-box"><div className="eyebrow">15M REFERENCE LEVELS</div><div className="level-row"><span>Destek bölgesi referansı</span><strong>{selected ? currency(selected.indicators.support, selected.price < 10 ? 4 : 2) : "—"}</strong></div><div className="level-row"><span>Direnç bölgesi referansı</span><strong>{selected ? currency(selected.indicators.resistance, selected.price < 10 ? 4 : 2) : "—"}</strong></div><p>Pivot tabanlı ilk referans seviyeleridir; kesin emir seviyesi değildir.</p></div>
      </div>
    </section>
    <section className="panel ai-panel"><div className="ai-header"><div className="ai-icon">✧</div><div><div className="eyebrow">GEMINI MARKET INTELLIGENCE</div><h2>AI piyasa analizi</h2><p>Yalnızca public mum ve gösterge verisi gönderilir; kişisel hesap veya bakiye bilgisi gönderilmez.</p></div></div>
      <div className="ai-controls"><div className="ai-symbol">Analiz edilecek varlık <strong>{selectedSymbol}</strong></div><button className="primary-button" onClick={runAnalysis} disabled={!selected || aiLoading}>{aiLoading ? <><span className="button-spinner" /> Analiz ediliyor…</> : "✧ Gemini ile analiz et"}</button></div>
      {!health?.geminiConfigured && <div className="notice">Gemini API anahtarı sunucu ortamına henüz eklenmemiş. Piyasa göstergeleri çalışır; AI analizi için sunucu tarafında GEMINI_API_KEY ayarlanmalıdır.</div>}
      {aiError && <div className="alert error-alert">{aiError}</div>}
      {analysis && <div className="analysis-result"><div className="analysis-meta">MODEL: {analysis.model} <span>·</span> {new Date(analysis.generatedAt).toLocaleString("tr-TR")}</div><div className="analysis-text">{analysis.commentary}</div><div className="analysis-footnote">Bu çıktı yalnızca piyasa yorumu niteliğindedir. Otomatik veya gerçek emir yetkisi yoktur.</div></div>}
    </section>
    <footer className="footer"><span>AI TRADING COMMAND CENTER <b>v0.5.0</b></span><span>Paper simulation only · No live execution</span></footer>
  </main>;
}
export default App;