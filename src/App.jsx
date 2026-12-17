import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import FuturesPaperPanel from "./FuturesPaperPanel.jsx";
import { calculateIndicators } from "../server/indicators.js";
import { evaluateMarket } from "./strategy/scanner.js";
import { analyzeDailyStructure } from "./strategy/dailyStructure.js";
import { createFuturesPaperState, getFuturesPaperMetrics, processFuturesPaperSnapshot, closeFuturesPaperPosition } from "./strategy/futuresPaperTrading.js";
import { parseSpotSymbolFilters } from "./strategy/spotFilters.js";
import { runBacktest as runHistoricalBacktest, DAY_MS } from "./strategy/backtest.js";
import { createLatestWriteQueue } from "./strategy/latestWriteQueue.js";
import { runStoredFuturesWalkForward } from "./strategy/storedFuturesWalkForward.js";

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

async function fetchBinanceSpotFilters() {
  const url = new URL("https://data-api.binance.vision/api/v3/exchangeInfo");
  url.searchParams.set("symbols", JSON.stringify(SYMBOLS));
  const response = await fetch(url);
  if (!response.ok) throw new Error("Binance Spot exchangeInfo HTTP " + response.status);
  const payload = await response.json();
  if (!Array.isArray(payload.symbols)) throw new Error("Binance Spot exchangeInfo formatı geçersiz.");
  return Object.fromEntries(payload.symbols.map((item) => [item.symbol, parseSpotSymbolFilters(item)]));
}

async function fetchBinanceDepthSnapshot(symbol) {
  const url = new URL("https://data-api.binance.vision/api/v3/depth");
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

async function fetchHistoricalCandles(symbol, startTime, endTime) {
  const candles = [];
  let cursor = startTime;
  let pages = 0;
  while (cursor <= endTime && pages < 20) {
    const url = new URL("https://data-api.binance.vision/api/v3/klines");
    url.searchParams.set("symbol", symbol);
    url.searchParams.set("interval", "5m");
    url.searchParams.set("startTime", String(cursor));
    url.searchParams.set("endTime", String(endTime));
    url.searchParams.set("limit", "1000");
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
    if (rows.length < 1000) break;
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
    try { const saved = localStorage.getItem("ai-trading-paper-futures-v1"); return saved ? JSON.parse(saved) : createFuturesPaperState(); }
    catch { return createFuturesPaperState(); }
  });
  const [paperStorageError, setPaperStorageError] = useState("");
  const [paperRemoteStatus, setPaperRemoteStatus] = useState("LOCAL_ONLY");
  const paperRemoteReady = useRef(false);
  const paperRemoteWriter = useRef(null);
  if (!paperRemoteWriter.current) {
    paperRemoteWriter.current = createLatestWriteQueue(async (state, { signal }) => {
      const response = await fetch("/api/paper/state", {
        method: "PUT", headers: { "Content-Type": "application/json" }, credentials: "same-origin",
        body: JSON.stringify({ state }), signal
      });
      if (!response.ok) throw new Error("Sunucu Paper Trading kaydı güncellenemedi.");
    }, {
      onSuccess: () => setPaperRemoteStatus("CONNECTED"),
      onError: (err) => {
        setPaperRemoteStatus("ERROR");
        setPaperStorageError(err.message || "Sunucu Paper Trading kaydı güncellenemedi.");
      }
    });
    paperRemoteWriter.current.disable();
  }
  const [backtestLoading, setBacktestLoading] = useState(false);
  const [backtestError, setBacktestError] = useState("");
  const [backtestResult, setBacktestResult] = useState(null);
  const [derivativesBacktestResult, setDerivativesBacktestResult] = useState(null);
  const [storageReady] = useState(() => {
    try { const key = "__paper_storage_test__"; localStorage.setItem(key, "1"); localStorage.removeItem(key); return true; }
    catch { return false; }
  });

  const loadMarket = useCallback(async () => {
    setRefreshing(true);
    try {
      const response = await fetch("/api/futures/market", { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.message || "Binance USD-M Futures verisi alınamadı.");
      if (payload.market !== "BINANCE_USDM_FUTURES" || !Array.isArray(payload.symbols)) {
        throw new Error("Futures market snapshot formatı geçersiz.");
      }
      const symbols = payload.symbols.map((market) => ({
        ...market,
        dailyAnalysis: analyzeDailyStructure(market.dailyCandles || [])
      }));
      const nextSignals = symbols.map((market) => evaluateMarket(market));
      setPaperState((previous) => processFuturesPaperSnapshot(previous, symbols, nextSignals, Date.now()));
      setSnapshot({ ...payload, symbols });
      setError("");
    } catch (err) { setError(err.message || "Binance Futures public veri bağlantısı başarısız."); }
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
    try { localStorage.setItem("ai-trading-paper-futures-v1", JSON.stringify(paperState)); setPaperStorageError(""); }
    catch { setPaperStorageError("Tarayıcı depolaması kullanılamıyor. Güvenlik için yeni paper işlemleri devre dışı bırakılmalıdır."); }
    if (!paperRemoteReady.current) return;
    paperRemoteWriter.current.enqueue(paperState);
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
  const paperPrices = Object.fromEntries((snapshot?.symbols || []).map((market) => [market.symbol, market.markPrice ?? market.price]));
  const paperMetrics = getFuturesPaperMetrics(paperState, paperPrices);
  const latestFundingEvent = paperState.events?.find((event) => event.type === "FUNDING") || null;
  const connectPaperStorage = async () => {
    const accessToken = window.prompt("Sunucu PAPER_STORE_ACCESS_TOKEN değerini gir. Bu değer yalnızca bu istekte kullanılır ve tarayıcıya kaydedilmez:");
    if (!accessToken) return;
    setPaperRemoteStatus("CONNECTING");
    paperRemoteReady.current = false;
    paperRemoteWriter.current.disable();
    try {
      const login = await fetch("/api/paper/session", {
        method: "POST", headers: { "Content-Type": "application/json" }, credentials: "same-origin",
        body: JSON.stringify({ accessToken })
      });
      if (!login.ok) throw new Error(login.status === 503 ? "Sunucu kalıcı depolama için yapılandırılmamış." : "Sunucu oturumu açılamadı.");
      const loaded = await fetch("/api/paper/state", { credentials: "same-origin", cache: "no-store" });
      if (!loaded.ok) throw new Error("Sunucudaki Paper Trading kaydı okunamadı.");
      const payload = await loaded.json();
      if (payload.state) {
        if (payload.state.mode !== "PAPER_ONLY" || payload.state.marketType !== "FUTURES" || !Array.isArray(payload.state.positions) || !Array.isArray(payload.state.trades) || !Array.isArray(payload.state.events)) {
          throw new Error("Sunucudaki kayıt geçerli PAPER_ONLY formatında değil.");
        }
        setPaperState(payload.state);
      } else {
        const local = paperState;
        const saved = await fetch("/api/paper/state", {
          method: "PUT", headers: { "Content-Type": "application/json" }, credentials: "same-origin",
          body: JSON.stringify({ state: local })
        });
        if (!saved.ok) throw new Error("Mevcut yerel Paper Trading kaydı sunucuya aktarılamadı.");
      }
      paperRemoteReady.current = true;
      paperRemoteWriter.current.enable();
      setPaperRemoteStatus("CONNECTED");
    } catch (err) {
      paperRemoteReady.current = false;
      setPaperRemoteStatus("ERROR");
      setPaperStorageError(err.message || "Kalıcı Paper Trading bağlantısı kurulamadı.");
    }
  };
  const disconnectPaperStorage = async () => {
    try { await fetch("/api/paper/session", { method: "DELETE", credentials: "same-origin" }); } catch {}
    paperRemoteReady.current = false;
    paperRemoteWriter.current.disable();
    setPaperRemoteStatus("LOCAL_ONLY");
  };
  const togglePaper = () => setPaperState((previous) => ({ ...previous, enabled: !previous.enabled }));
  const resetPaper = () => { if (window.confirm("Sanal Futures bakiye, açık pozisyonlar ve işlem geçmişi sıfırlansın mı?")) setPaperState(createFuturesPaperState()); };
  const executeHistoricalBacktest = async () => {
    setBacktestLoading(true);
    setBacktestError("");
    setBacktestResult(null);
    setDerivativesBacktestResult(null);
    try {
      const intervalMs = 5 * 60 * 1000;
      const endTime = Math.floor(Date.now() / intervalMs) * intervalMs - 1;
      const startTime = endTime + 1 - 105 * DAY_MS;
      const report = await runStoredFuturesWalkForward({
        startTime,
        endTime,
        warmupDays: 15,
        testDays: 30,
        stepDays: 30
      });
      setBacktestResult(report);
    } catch (err) {
      const message = err.status === 401
        ? "Önce Paper sunucu kaydına bağlanmalısın. Futures geçmiş verileri yetkili oturumla okunur."
        : err.message || "Futures walk-forward simülasyonu başarısız.";
      setBacktestError(message);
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
    <header className="topbar"><div className="brand"><div className="brand-mark">A</div><div><div className="brand-name">TRADING COMMAND CENTER</div><div className="brand-subtitle">AI destekli piyasa analizi</div></div></div><div className="top-status"><span className="status-pill"><i className="pulse-dot" /> FUTURES PUBLIC DATA</span><span className="status-pill paper-pill">FUTURES PAPER · LIVE OFF</span></div></header>
    <FuturesPaperPanel />
    <section className="hero"><div><div className="eyebrow">MARKET OVERVIEW / USDT-M FUTURES</div><h1>Piyasa Komuta Merkezi</h1><p>Binance USDT-M Futures fiyatlarını, funding oranlarını ve mark-price verilerini izle; stratejileri yalnızca sanal bakiyeyle test et.</p></div><div className="hero-actions"><div className="updated">Son veri alımı <strong>{updatedAt}</strong></div><button className="secondary-button" onClick={() => loadMarket(true)} disabled={refreshing}>{refreshing ? "Yenileniyor…" : "↻ Veriyi yenile"}</button></div></section>
    <section className="safety-strip"><div className="safety-icon">✓</div><div><strong>Güvenli test modu</strong><span>Üst bölümde Binance USDⓈ-M Futures için ayrı sanal LONG/SHORT motoru bulunur. Aşağıdaki Spot analiz alanı eski modüldür. Hiçbir bölüm gerçek emir, para transferi veya çekim yapmaz.</span></div></section>
    <section className="panel account-panel">
      <div className="section-heading"><div><div className="eyebrow">LEGACY FUTURES / PRIVATE READ-ONLY</div><h2>Hesap görünümü (salt okunur)</h2></div><span className="status-pill paper-pill">EMİR GÖNDERME KAPALI</span></div>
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
      <div className="section-heading"><div><div className="eyebrow">FUTURES HISTORICAL VALIDATION</div><h2>USDT-M Futures walk-forward doğrulama</h2></div><span className="decision-chip signal-wait">SADECE SANAL TEST</span></div>
      <p className="paper-safety-note">Binance USDⓈ-M Futures sözleşme mumları, ayrı mark-price mumları ve funding geçmişi kullanılır. Long ve Short simüle edilir; kaldıraç varsayılan 5x, işlem riski %0,5 ve günlük kayıp kilidi %1,5'tir. Her fold için sözleşme/mark verisi en az %99,5 kapsama ve funding kaydı gereklidir. Gerçek emir gönderilmez.</p>
      <div className="paper-toolbar"><div><strong>Test aralığı: 105 gün Futures verisi</strong><small>15 günlük ısınma + üç ayrı 30 günlük out-of-sample dönem. Önce Paper sunucu kaydına bağlanmalı ve Futures veri toplayıcısı çalışıyor olmalı.</small></div><div className="paper-actions"><button className="primary-button" onClick={executeHistoricalBacktest} disabled={backtestLoading}>{backtestLoading ? "Futures verileri yükleniyor ve test ediliyor…" : "Futures walk-forward çalıştır"}</button></div></div>
      {backtestError && <div className="alert error-alert">{backtestError}</div>}
      {backtestLoading && <div className="notice">BTC, ETH, SOL ve WIF için sözleşme mumları, mark-price mumları ve funding geçmişi kontrol ediliyor. Eksik veri varsa test güvenlik için durdurulur.</div>}
      {backtestResult && <>
        <div className="analysis-meta">{backtestResult.market} · {backtestResult.timeframe} · {backtestResult.folds.length} out-of-sample fold · Minimum veri kapsaması {backtestResult.minimumCoveragePct}%</div>
        <div className="paper-metrics">
          <Metric label="POZİTİF DÖNEM" value={backtestResult.summary.positiveFolds + " / " + backtestResult.summary.foldCount} />
          <Metric label="POZİTİF DÖNEM ORANI" value={currency(backtestResult.summary.positiveFoldRatePct, 1) + "%"} />
          <Metric label="ORTALAMA GETİRİ" value={currency(backtestResult.summary.meanReturnPct, 2) + "%"} />
          <Metric label="EN KÖTÜ DÖNEM" value={currency(backtestResult.summary.worstFoldReturnPct, 2) + "%"} />
          <Metric label="ORT. MAKS. DÜŞÜŞ" value={currency(backtestResult.summary.meanMaxDrawdownPct, 2) + "%"} />
          <Metric label="TOPLAM İŞLEM" value={String(backtestResult.summary.totalTrades)} />
        </div>
        <div className="paper-subheading"><strong>Out-of-sample dönemleri</strong><span>Her fold bağımsız testtir</span></div>
        <div className="paper-table-wrap"><table className="paper-table"><thead><tr><th>Dönem</th><th>Başlangıç</th><th>Bitiş</th><th>Getiri</th><th>Max düşüş</th><th>İşlem</th><th>Kazanma</th><th>Profit factor</th></tr></thead><tbody>{backtestResult.folds.map((fold) => <tr key={fold.index}><td>{fold.index}</td><td>{dateLabel(fold.testStart)}</td><td>{dateLabel(fold.testEnd)}</td><td className={fold.metrics.returnPct >= 0 ? "positive" : "negative"}>{percent(fold.metrics.returnPct)}</td><td>{currency(fold.metrics.maxDrawdownPct, 2)}%</td><td>{fold.metrics.totalTrades}</td><td>{currency(fold.metrics.winRatePct, 1)}%</td><td>{fold.metrics.profitFactor == null ? "—" : currency(fold.metrics.profitFactor, 2)}</td></tr>)}</tbody></table></div>
        <div className="paper-safety-note">Bu sonuçlar yalnızca geçmiş Futures verisi üzerinde sanal simülasyondur. Likidasyon hesabı yapılandırılabilir bakım marjı varsayımına dayanır; Binance'ın pozisyon kademelerine göre gerçek likidasyon fiyatını garanti etmez. Spread, kayma ve komisyon varsayımları sonucu etkiler.</div>
      </>}
      {!backtestResult && !backtestLoading && !backtestError && <div className="empty-state paper-empty">Henüz Futures geçmiş verisi üzerinde walk-forward testi çalıştırılmadı.</div>}
    </section>
    <section className="panel paper-panel">
      <div className="section-heading"><div><div className="eyebrow">SIMULATED EXECUTION ENGINE</div><h2>Paper trading masası</h2></div><span className="decision-chip signal-wait">GERÇEK PARA YOK</span></div>
      <div className="paper-subheading"><strong>Kalıcı sunucu kaydı</strong><span>{paperRemoteStatus === "CONNECTED" ? "BAĞLI" : paperRemoteStatus === "CONNECTING" ? "BAĞLANIYOR" : paperRemoteStatus === "ERROR" ? "BAĞLANTI HATASI" : "YALNIZCA TARAYICI"}</span></div>
      <div className="paper-actions"><button className="secondary-button" onClick={paperRemoteStatus === "CONNECTED" ? disconnectPaperStorage : connectPaperStorage} disabled={paperRemoteStatus === "CONNECTING"}>{paperRemoteStatus === "CONNECTED" ? "Sunucu bağlantısını kes" : "Sunucu kaydına bağlan"}</button></div>
      <div className="paper-safety-note">Sunucu bağlantısı isteğe bağlıdır. Bağlanırken sunucuda kayıt varsa o yüklenir; kayıt yoksa mevcut yerel kayıt ilk kez aktarılır. Erişim anahtarı tarayıcı depolamasına yazılmaz.</div>
      <div className="paper-toolbar"><div><strong>{paperState.enabled ? "OTOMATİK PAPER AÇIK" : "OTOMATİK PAPER KAPALI"}</strong><small>Sanal 100 USDT bakiye · izole marjin · LONG/SHORT · varsayılan 5x kaldıraç</small></div><div className="paper-actions"><button className={paperState.enabled ? "secondary-button danger-button" : "primary-button"} onClick={togglePaper} disabled={!storageReady || Boolean(paperStorageError)}>{paperState.enabled ? "Otomatiği durdur" : "Paper otomatiği başlat"}</button><button className="secondary-button" onClick={resetPaper}>Sıfırla</button></div></div>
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
        <Metric label="KAZANMA ORANI" value={currency(paperMetrics.winRatePct, 1) + "%"} />
      </div>
      <div className="paper-subheading"><strong>Açık sanal pozisyonlar</strong><span>{paperState.positions.length} / {Math.min(2, paperState.settings.maxOpenPositions)}</span></div>
      {paperState.positions.length ? <div className="paper-position-list">{paperState.positions.map((position) => {
        const mark = paperPrices[position.symbol] || position.lastMarkPrice;
        const move = (mark - position.entry) * (position.side === "LONG" ? 1 : -1) * position.remainingQty;
        return <div className="paper-position" key={position.id}><div><strong>{position.symbol} · {position.side}</strong><small>{position.target1Done ? "TP1 alındı · stop girişte" : "İlk hedef bekleniyor"}</small></div><div><small>Giriş / Son</small><b>{currency(position.entry, 2)} / {currency(mark, 2)}</b></div><div><small>Miktar / Marjin</small><b>{currency(position.remainingQty, 5)} / {currency(position.margin, 2)} USDT</b></div><div><small>Likidasyon / Kaldıraç</small><b>{currency(position.liquidationPrice, 2)} · {paperState.settings.leverage}x</b></div><div><small>Açık PnL</small><b className={move >= 0 ? "positive" : "negative"}>{move >= 0 ? "+" : ""}{currency(move, 3)} USDT</b></div><button className="secondary-button close-position" onClick={() => setPaperState((previous) => closeFuturesPaperPosition(previous, position.symbol, snapshot?.symbols?.find((market) => market.symbol === position.symbol), Date.now()))}>Pozisyonu kapat</button></div>;
      })}</div> : <div className="empty-state paper-empty">Açık sanal pozisyon yok. Otomatik paper motorunu açarsan teyitli sinyallerde sanal işlemler başlar.</div>}
      {latestFundingEvent && <div className="paper-safety-note"><strong>Son funding kaydı:</strong> {latestFundingEvent.symbol} · {currency(latestFundingEvent.fundingRate, 5)} · {currency(latestFundingEvent.payment, 4)} USDT.</div>}
      <div className="paper-subheading"><strong>İşlem günlüğü</strong><span>Son 10 kayıt</span></div>
      {paperState.trades.length ? <div className="paper-table-wrap"><table className="paper-table"><thead><tr><th>Varlık</th><th>Yön</th><th>Giriş</th><th>Çıkış</th><th>Net PnL</th><th>Durum</th></tr></thead><tbody>{paperState.trades.slice(0,10).map((trade) => <tr key={trade.id}><td>{trade.symbol}</td><td>{trade.side}</td><td>{currency(trade.entryPrice,2)}</td><td>{trade.exitPrice ? currency(trade.exitPrice,2) : "—"}</td><td className={trade.netPnl >= 0 ? "positive" : "negative"}>{trade.netPnl >= 0 ? "+" : ""}{currency(trade.netPnl,3)}</td><td>{trade.status === "OPEN" ? "Açık" : trade.exitReason || "Kapalı"}</td></tr>)}</tbody></table></div> : <div className="empty-state paper-empty">Henüz paper işlem kaydı yok.</div>}
      <div className="paper-safety-note">Futures Paper varsayılanları: işlem başına %0,5 özkaynak riski · günlük %1,5 kayıp kilidi · ayarlanabilir 1–125x sanal kaldıraç (varsayılan 5x) · izole marjin · LONG/SHORT · funding ve mark-price likidasyon simülasyonu. Motor tarayıcı açıkken 30 saniyede bir veriyi yeniler; gerçek emir göndermez ve 7/24 sunucu botu değildir.</div>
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
    <footer className="footer"><span>AI TRADING COMMAND CENTER <b>v0.6.0</b></span><span>Paper simulation only · No live execution</span></footer>
  </main>;
}
export default App;