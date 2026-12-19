import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createFuturesPaperState, getFuturesPaperMetrics, openFuturesPaperPosition,
  processFuturesPaperSnapshot, closeFuturesPaperPositionFromMarket
} from "./strategy/futuresPaperTrading.js";
import "./FuturesPaperDesk.css";
import { calculateIndicators } from "../server/indicators.js";
import { evaluateMarket } from "./strategy/scanner.js";
import { createLatestWriteQueue } from "./strategy/latestWriteQueue.js";
import { isValidFuturesCandle, normalizeFundingSettlementRows, FUTURES_INTERVAL_MS } from "./strategy/futuresHistoricalData.js";

const SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "WIFUSDT"];
const TIMEFRAMES = ["5m", "15m", "1h", "4h"];
const STORE_KEY = "ai-trading-futures-paper-v1";
const API = "https://fapi.binance.com";

const money = (value, digits = 2) => Number.isFinite(value)
  ? new Intl.NumberFormat("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value)
  : "—";

async function getJson(path) {
  const response = await fetch(API + path, { cache: "no-store" });
  if (!response.ok) throw new Error("Binance USD-M public API HTTP " + response.status);
  return response.json();
}

function parseFilters(exchangeInfo) {
  const bySymbol = {};
  for (const item of exchangeInfo.symbols || []) {
    if (!SYMBOLS.includes(item.symbol) || item.status !== "TRADING" ||
        item.contractType !== "PERPETUAL" || item.quoteAsset !== "USDT" ||
        item.marginAsset !== "USDT") continue;
    const filters = Object.fromEntries((item.filters || []).map((filter) => [filter.filterType, filter]));
    const lot = filters.MARKET_LOT_SIZE?.stepSize && Number(filters.MARKET_LOT_SIZE.stepSize) > 0
      ? filters.MARKET_LOT_SIZE : filters.LOT_SIZE;
    const notional = filters.NOTIONAL?.minNotional ?? filters.MIN_NOTIONAL?.notional;
    const normalized = {
      tickSize: Number(filters.PRICE_FILTER?.tickSize),
      stepSize: Number(lot?.stepSize),
      minQty: Number(lot?.minQty),
      maxQty: Number(lot?.maxQty),
      minNotional: Number(notional)
    };
    if (![normalized.tickSize, normalized.stepSize, normalized.minQty,
      normalized.maxQty, normalized.minNotional].every((value) => Number.isFinite(value) && value > 0) ||
      normalized.maxQty < normalized.minQty) continue;
    bySymbol[item.symbol] = normalized;
  }
  return bySymbol;
}

async function fetchFuturesMarkets() {
  const [exchangeInfo, ...rows] = await Promise.all([
    getJson("/fapi/v1/exchangeInfo"),
    ...SYMBOLS.map(async (symbol) => {
      const [premium, depthResult, fundingRows, ...frameRows] = await Promise.all([
        getJson("/fapi/v1/premiumIndex?symbol=" + symbol),
        getJson("/fapi/v1/depth?symbol=" + symbol + "&limit=5").then((data) => ({
          data, observedAt: Date.now()
        })),
        getJson("/fapi/v1/fundingRate?symbol=" + symbol + "&limit=1000"),
        ...TIMEFRAMES.map((interval) => getJson("/fapi/v1/klines?symbol=" + symbol + "&interval=" + interval + "&limit=160"))
      ]);
      const depth = depthResult.data;
      const bookObservedAt = depthResult.observedAt;
      const now = Date.now();
      const bids = (depth.bids || []).map(([p]) => Number(p));
      const asks = (depth.asks || []).map(([p]) => Number(p));
      const bestBid = Math.max(...bids);
      const bestAsk = Math.min(...asks);
      const frames = Object.fromEntries(TIMEFRAMES.map((interval, index) => {
        const candles = (frameRows[index] || []).map((row) => ({
          openTime: Number(row[0]), open: Number(row[1]), high: Number(row[2]),
          low: Number(row[3]), close: Number(row[4]), volume: Number(row[5]),
          closeTime: Number(row[6])
        })).filter((candle) => isValidFuturesCandle(candle, FUTURES_INTERVAL_MS[interval], now));
        if (candles.length < 55) throw new Error(symbol + " " + interval + " için yeterli kapanmış Futures mumu yok.");
        return [interval, { indicators: calculateIndicators(candles), candles }];
      }));
      const fundingHistory = normalizeFundingSettlementRows(fundingRows);
      const latestFunding = fundingHistory[fundingHistory.length - 1];
      const lastClosedCandle = frames["5m"].candles[frames["5m"].candles.length - 1];
      const markPrice = Number(premium.markPrice);
      const markPriceObservedAt = Number(premium.time);
      if (!(bestBid > 0 && bestAsk > bestBid && markPrice > 0) ||
          !Number.isSafeInteger(markPriceObservedAt) || markPriceObservedAt <= 0 ||
          !latestFunding) {
        throw new Error(symbol + " Futures verisi eksik veya geçersiz.");
      }
      const signalMarket = {
        symbol,
        timeframes: Object.fromEntries(TIMEFRAMES.map((tf) => [tf, frames[tf].indicators]))
      };
      const signal = {
        ...evaluateMarket(signalMarket, { threshold: 65, allowShort: true }),
        signalCandleCloseTime: lastClosedCandle.closeTime
      };
      return {
        symbol, markPrice,
        markPriceObservedAt,
        fundingRate: Number(latestFunding.fundingRate),
        fundingTime: Number(latestFunding.fundingTime),
        fundingHistory,
        book: { bestBid, bestAsk, observedAt: bookObservedAt },
        lastClosedCandle,
        timeframes: signalMarket.timeframes,
        signal,
        exchangeFilters: null
      };
    })
  ]);
  const filters = parseFilters(exchangeInfo);
  return rows.map((market) => {
    const exchangeFilters = filters[market.symbol];
    if (!exchangeFilters) throw new Error(market.symbol + " aktif USDT perpetual sözleşme filtreleri doğrulanamadı.");
    return { ...market, exchangeFilters };
  });
}

function loadInitialState() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
    if (saved?.product === "BINANCE_USDM_FUTURES" && saved?.mode === "PAPER_ONLY"
      && Array.isArray(saved.positions) && Array.isArray(saved.trades)) {
      // A page reload must never silently resume automated virtual entries.
      saved.enabled = false;
      return saved;
    }
  } catch {}
  return createFuturesPaperState();
}

export default function FuturesPaperDesk() {
  const [state, setState] = useState(loadInitialState);
  const [markets, setMarkets] = useState([]);
  const [selected, setSelected] = useState("ETHUSDT");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [updatedAt, setUpdatedAt] = useState(null);
  const [notice, setNotice] = useState("");
  const signals = useMemo(() => markets.map((item) => item.signal).filter(Boolean), [markets]);
  const [remoteStatus, setRemoteStatus] = useState("LOCAL_ONLY");
  const [storageError, setStorageError] = useState("");
  const remoteReady = useRef(false);
  const remoteWriter = useRef(null);
  if (!remoteWriter.current) {
    remoteWriter.current = createLatestWriteQueue(async (snapshot, { signal }) => {
      const response = await fetch("/api/paper/state", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ state: snapshot }),
        signal
      });
      if (!response.ok) throw new Error("Sunucu Futures paper kaydı güncellenemedi (HTTP " + response.status + ").");
    }, {
      onSuccess: () => setRemoteStatus("CONNECTED"),
      onError: (error) => {
        setRemoteStatus("ERROR");
        setStorageError(error.message || "Sunucu Futures paper kaydı güncellenemedi.");
      }
    });
    remoteWriter.current.disable();
  }

  const refresh = useCallback(async () => {
    try {
      const nextMarkets = await fetchFuturesMarkets();
      const now = Date.now();
      setMarkets(nextMarkets);
      setState((previous) => processFuturesPaperSnapshot(previous, nextMarkets, nextMarkets.map((item) => item.signal).filter(Boolean), now));
      setUpdatedAt(now);
      setError("");
    } catch (err) {
      setError(err.message || "USD-M Futures verisi alınamadı.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, 30000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  useEffect(() => {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); }
    catch { setError("Futures sanal kayıt tarayıcıya kaydedilemedi. Tarayıcı depolama alanını kontrol et."); }
    if (remoteReady.current) remoteWriter.current.enqueue(state);
  }, [state]);

  const connectRemoteStorage = async () => {
    const accessToken = window.prompt("Sunucu PAPER_STORE_ACCESS_TOKEN değerini gir. Bu anahtar Binance API anahtarı değildir ve tarayıcıya kaydedilmez:");
    if (!accessToken) return;
    remoteReady.current = false;
    remoteWriter.current.disable();
    setRemoteStatus("CONNECTING");
    setStorageError("");
    try {
      const login = await fetch("/api/paper/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ accessToken })
      });
      if (!login.ok) throw new Error(login.status === 503
        ? "Sunucu kalıcı kayıt için yapılandırılmamış."
        : "Paper kayıt oturumu açılamadı (HTTP " + login.status + ").");
      const loaded = await fetch("/api/paper/state", {
        credentials: "same-origin",
        cache: "no-store"
      });
      if (!loaded.ok) throw new Error("Sunucudaki Futures paper kaydı okunamadı (HTTP " + loaded.status + ").");
      const payload = await loaded.json();
      if (payload.state) {
        const saved = payload.state;
        if (saved.product !== "BINANCE_USDM_FUTURES" || saved.mode !== "PAPER_ONLY" ||
            saved.marginMode !== "ISOLATED" || !Array.isArray(saved.positions) ||
            !Array.isArray(saved.trades) || !Array.isArray(saved.events)) {
          throw new Error("Sunucudaki kayıt geçerli Futures PAPER_ONLY formatında değil.");
        }
        setState({ ...saved, enabled: false });
      } else {
        const saved = await fetch("/api/paper/state", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ state })
        });
        if (!saved.ok) throw new Error("Yerel sanal kayıt sunucuya aktarılamadı (HTTP " + saved.status + ").");
      }
      remoteReady.current = true;
      remoteWriter.current.enable();
      setRemoteStatus("CONNECTED");
    } catch (error) {
      remoteReady.current = false;
      remoteWriter.current.disable();
      setRemoteStatus("ERROR");
      setStorageError(error.message || "Sunucu Futures paper kaydı bağlanamadı.");
    }
  };

  const disconnectRemoteStorage = async () => {
    try {
      await fetch("/api/paper/session", { method: "DELETE", credentials: "same-origin" });
    } catch {}
    remoteReady.current = false;
    remoteWriter.current.disable();
    setRemoteStatus("LOCAL_ONLY");
  };

  const metrics = useMemo(() => getFuturesPaperMetrics(state), [state]);
  const market = markets.find((item) => item.symbol === selected);
  const toggle = () => setState((previous) => ({ ...previous, enabled: !previous.enabled }));

  const open = (side) => {
    if (!state.enabled) { setNotice("Önce sanal işlem motorunu etkinleştir."); return; }
    if (!market) { setNotice("Güncel Futures verisi bekleniyor."); return; }
    const price = market.markPrice;
    const distance = price * 0.015;
    const target1Distance = price * 0.015;
    const target2Distance = price * 0.03;
    const tradePlan = side === "LONG"
      ? { stop: price - distance, target1: price + target1Distance, target2: price + target2Distance }
      : { stop: price + distance, target1: price - target1Distance, target2: price - target2Distance };
    const signal = { symbol: selected, decision: side, tradePlan };
    const next = openFuturesPaperPosition(state, market, signal, Date.now());
    if (next.positions.length === state.positions.length) {
      setNotice("İşlem açılmadı. Minimum miktar, minimum notional, risk veya veri kontrolleri işlemi reddetmiş olabilir.");
      return;
    }
    setState(next);
    setNotice(side + " sanal pozisyon açıldı. 5x'i aşmayan izole teminat kullanılıyor.");
  };

  const close = (position) => {
    const live = markets.find((item) => item.symbol === position.symbol);
    if (!live) return setNotice("Kapatmak için güncel mark fiyatı bekleniyor.");
    const now = Date.now();
    const next = closeFuturesPaperPositionFromMarket(state, position.id, live, now);
    if (next.positions.some((item) => item.id === position.id)) {
      setNotice("Sanal pozisyon kapatılmadı. Mark fiyatı veya emir defteri verisi eski, gelecek zamanlı ya da sözleşmeyle eşleşmiyor; veriyi yenile.");
      return;
    }
    setState(next);
    setNotice(position.symbol + " sanal pozisyon güncel mark fiyatıyla kapatıldı.");
  };

  return <section className="futures-desk panel">
    <div className="section-heading">
      <div><div className="eyebrow">BINANCE USDⓈ-M · VIRTUAL EXECUTION</div><h2>Futures Paper Trading</h2></div>
      <span className="decision-chip signal-wait">SADECE SANAL İŞLEM</span>
    </div>
    <div className="futures-banner">
      <div><strong>5x kaldıraç üst sınırı · ISOLATED marjin</strong><span>Gerçek Binance hesabına emir gönderilmez. API anahtarı kullanılmaz. Veriler Binance'in herkese açık USDⓈ-M Futures uç noktalarından alınır.</span></div>
      <button className={state.enabled ? "secondary-button danger-button" : "primary-button"} onClick={toggle}>{state.enabled ? "Sanal motoru durdur" : "Sanal motoru etkinleştir"}</button>
    </div>
    <div className="futures-storage-actions">
      <span>Kalıcı kayıt: {remoteStatus === "CONNECTED" ? "Bağlı" : remoteStatus === "CONNECTING" ? "Bağlanıyor" : remoteStatus === "ERROR" ? "Hata" : "Yalnızca bu tarayıcı"}</span>
      <button className="secondary-button" onClick={connectRemoteStorage} disabled={remoteStatus === "CONNECTING"}>Sunucu kaydını bağla</button>
      {remoteStatus === "CONNECTED" && <button className="secondary-button" onClick={disconnectRemoteStorage}>Bağlantıyı kes</button>}
    </div>
    {storageError && <div className="notice">{storageError}</div>}
    <div className="futures-metrics">
      <div><small>SANAL ÖZKAYNAK</small><strong>{money(metrics.equity)} USDT</strong></div>
      <div><small>KULLANILABİLİR BAKİYE</small><strong>{money(metrics.freeBalance)} USDT</strong></div>
      <div><small>İZOLE TEMİNAT</small><strong>{money(metrics.usedMargin)} USDT</strong></div>
      <div><small>AÇIK PNL</small><strong className={metrics.unrealizedPnl >= 0 ? "positive" : "negative"}>{metrics.unrealizedPnl >= 0 ? "+" : ""}{money(metrics.unrealizedPnl)} USDT</strong></div>
      <div><small>KAPANAN İŞLEM</small><strong>{metrics.closedTrades}</strong></div>
      <div><small>KAZANMA ORANI</small><strong>{money(metrics.winRatePct, 1)}%</strong></div>
    </div>
    <div className="futures-toolbar">
      <label htmlFor="futures-symbol">Sözleşme</label>
      <select id="futures-symbol" value={selected} onChange={(event) => setSelected(event.target.value)}>
        {SYMBOLS.map((symbol) => <option key={symbol} value={symbol}>{symbol}</option>)}
      </select>
      <label htmlFor="futures-paper-leverage">Sanal kaldıraç</label>
      <select
        id="futures-paper-leverage"
        aria-label="Sanal Futures kaldıraç oranı"
        value={state.settings.leverage}
        onChange={(event) => {
          const leverage = Number(event.target.value);
          setState((previous) => ({
            ...previous,
            settings: {
              ...previous.settings,
              leverage: Math.min(5, Math.max(1, leverage))
            }
          }));
        }}
      >
        {[1, 2, 3, 4, 5].map((leverage) => <option key={leverage} value={leverage}>{leverage}x</option>)}
      </select>
      <span className="futures-price">{market ? money(market.markPrice, market.markPrice < 1 ? 5 : 2) : "—"} USDT</span>
      <span className="futures-updated">{updatedAt ? "Güncellendi " + new Date(updatedAt).toLocaleTimeString("tr-TR") : "Veri bekleniyor"}</span>
      <button className="secondary-button" onClick={refresh} disabled={loading}>↻ Yenile</button>
    </div>
    {loading && <div className="empty-state">Binance USDⓈ-M Futures verileri yükleniyor…</div>}
    {error && <div className="alert error-alert">{error}</div>}
    <div className="paper-subheading"><strong>Otomatik strateji taraması</strong><span>4 varlık · 4 zaman dilimi · LONG / SHORT</span></div>
    <div className="futures-signals">{signals.map((signal) => <div className="futures-signal-row" key={signal.symbol}><strong>{signal.symbol}</strong><span className={signal.decision === "LONG" ? "positive" : signal.decision === "SHORT" ? "negative" : "muted"}>{signal.decision}</span><span>Skor {signal.score}</span><span>{signal.status === "DATA_INCOMPLETE" ? "Veri eksik" : signal.decision === "WAIT" ? "Teyit bekleniyor" : "Araştırma sinyali"}</span></div>)}{!signals.length && <div className="empty-state">Strateji verileri yükleniyor…</div>}</div>
    <div className="futures-order-actions">
      <button className="primary-button futures-long" onClick={() => open("LONG")} disabled={!state.enabled || !market}>LONG sanal aç</button>
      <button className="primary-button futures-short" onClick={() => open("SHORT")} disabled={!state.enabled || !market}>SHORT sanal aç</button>
      <span>Manuel test: %1,5 stop · %1,5 TP1 · %3 TP2. Motor etkinse otomatik sinyaller de yalnızca sanal pozisyon açabilir.</span>
    </div>
    {notice && <div className="notice">{notice}</div>}
    <div className="paper-subheading"><strong>Açık Futures pozisyonları</strong><span>{state.positions.length} / {state.settings.maxOpenPositions}</span></div>
    {state.positions.length ? <div className="paper-table-wrap"><table className="paper-table">
      <thead><tr><th>Sözleşme</th><th>Yön</th><th>Giriş / Mark</th><th>Kaldıraç</th><th>Teminat</th><th title="Sabit varsayılan bakım marjı oranıyla hesaplanan yaklaşık değer; sözleşmeye özel Binance risk kademesi değildir.">Likidasyon tahmini ≈</th><th>Açık PnL</th><th></th></tr></thead>
      <tbody>{state.positions.map((position) => {
        const pnl = (position.markPrice - position.entryPrice) * (position.side === "LONG" ? 1 : -1) * position.remainingQty;
        return <tr key={position.id}>
          <td>{position.symbol}</td><td className={position.side === "LONG" ? "positive" : "negative"}>{position.side}</td>
          <td>{money(position.entryPrice, 4)} / {money(position.markPrice, 4)}</td>
          <td>{position.leverage}x</td><td>{money(position.isolatedWallet, 3)} USDT</td>
          <td title={position.liquidationEstimateType === "FIXED_MMR_APPROXIMATION" ? "Yaklaşık hesap: bakım marjı oranı " + (Number(position.maintenanceMarginRateUsed) * 100).toFixed(3) + "% varsayılmıştır. Gerçek Binance risk kademesi doğrulanmamıştır." : "Likidasyon tahmini mevcut değil."}>{position.liquidationPrice ? "≈ " + money(position.liquidationPrice, 4) : "Doğrulanmadı"}</td>
          <td className={pnl >= 0 ? "positive" : "negative"}>{pnl >= 0 ? "+" : ""}{money(pnl, 4)}</td>
          <td><button className="secondary-button" onClick={() => close(position)}>Sanal kapat</button></td>
        </tr>;
      })}</tbody>
    </table></div> : <div className="empty-state paper-empty">Henüz açık Futures sanal pozisyonu yok.</div>}
    <div className="paper-subheading"><strong>İşlem geçmişi</strong><span>{state.trades.length} kayıt</span></div>
    {state.trades.length ? <div className="paper-table-wrap"><table className="paper-table">
      <thead><tr><th>Sözleşme</th><th>Yön</th><th>Giriş</th><th>Çıkış</th><th>Net PnL</th><th>Durum</th></tr></thead>
      <tbody>{state.trades.slice(0, 15).map((trade) => <tr key={trade.id}>
        <td>{trade.symbol}</td><td>{trade.side}</td><td>{money(trade.entryPrice, 4)}</td>
        <td>{trade.exitPrice ? money(trade.exitPrice, 4) : "—"}</td>
        <td className={(trade.netPnl || 0) >= 0 ? "positive" : "negative"}>{trade.netPnl == null ? "—" : money(trade.netPnl, 4) + " USDT"}</td>
        <td>{trade.status === "OPEN" ? "Açık" : trade.exitReason || "Kapalı"}</td>
      </tr>)}</tbody>
    </table></div> : <div className="empty-state paper-empty">Henüz tamamlanmış işlem yok.</div>}
    <div className="paper-safety-note">Likidasyon fiyatı sabit varsayılan bakım marjı oranıyla yapılan yaklaşık tahmindir (≈); pozisyona kullanılan oran işlem kaydında saklanır. Binance'in sözleşmeye özel risk kademeleri doğrulanmadığı için bu değer gerçek Binance likidasyon fiyatı değildir. Mum içindeki stop ve hedef çakışmalarında simülatör önce stop varsayımını uygular. Bu panel şu aşamada kullanıcı tarafından tetiklenen sanal LONG/SHORT işlemlerini ve otomatik sanal çıkışları destekler; strateji sinyalleri bağlanmıştır; Futures tarihsel backtest henüz bağlı değildir.</div>
  </section>;
}
