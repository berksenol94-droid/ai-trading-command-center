import { useCallback, useEffect, useMemo, useState } from "react";
import {
  createFuturesPaperState, getFuturesPaperMetrics, openFuturesPaperPosition,
  processFuturesPaperSnapshot, closeFuturesPaperPosition
} from "./strategy/futuresPaperTrading.js";
import "./FuturesPaperDesk.css";

const SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "WIFUSDT"];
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
    if (!SYMBOLS.includes(item.symbol) || item.status !== "TRADING") continue;
    const filters = Object.fromEntries((item.filters || []).map((filter) => [filter.filterType, filter]));
    const lot = filters.MARKET_LOT_SIZE?.stepSize && Number(filters.MARKET_LOT_SIZE.stepSize) > 0
      ? filters.MARKET_LOT_SIZE : filters.LOT_SIZE;
    const notional = filters.NOTIONAL?.minNotional ?? filters.MIN_NOTIONAL?.notional;
    bySymbol[item.symbol] = {
      stepSize: Number(lot?.stepSize),
      minQty: Number(lot?.minQty),
      maxQty: Number(lot?.maxQty),
      minNotional: Number(notional)
    };
  }
  return bySymbol;
}

async function fetchFuturesMarkets() {
  const [exchangeInfo, ...rows] = await Promise.all([
    getJson("/fapi/v1/exchangeInfo"),
    ...SYMBOLS.map(async (symbol) => {
      const [premium, depth, candles, fundingRows] = await Promise.all([
        getJson("/fapi/v1/premiumIndex?symbol=" + symbol),
        getJson("/fapi/v1/depth?symbol=" + symbol + "&limit=5"),
        getJson("/fapi/v1/klines?symbol=" + symbol + "&interval=5m&limit=2"),
        getJson("/fapi/v1/fundingRate?symbol=" + symbol + "&limit=1")
      ]);
      const bids = (depth.bids || []).map(([p, q]) => [Number(p), Number(q)]);
      const asks = (depth.asks || []).map(([p, q]) => [Number(p), Number(q)]);
      const bestBid = Math.max(...bids.map(([p]) => p));
      const bestAsk = Math.min(...asks.map(([p]) => p));
      const last = candles?.[candles.length - 2];
      const latestFunding = fundingRows?.[fundingRows.length - 1];
      if (!(bestBid > 0 && bestAsk > bestBid) || !last || !latestFunding) throw new Error(symbol + " Futures verisi eksik.");
      return {
        symbol,
        markPrice: Number(premium.markPrice),
        fundingRate: Number(latestFunding.fundingRate),
        fundingTime: Number(latestFunding.fundingTime),
        book: { bestBid, bestAsk, observedAt: Date.now() },
        lastClosedCandle: {
          open: Number(last[1]), high: Number(last[2]), low: Number(last[3]),
          close: Number(last[4]), closeTime: Number(last[6])
        },
        exchangeFilters: null
      };
    })
  ]);
  const filters = parseFilters(exchangeInfo);
  return rows.map((market) => ({ ...market, exchangeFilters: filters[market.symbol] }));
}

function loadInitialState() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
    if (saved?.product === "BINANCE_USDM_FUTURES" && saved?.mode === "PAPER_ONLY"
      && Array.isArray(saved.positions) && Array.isArray(saved.trades)) return saved;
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

  const refresh = useCallback(async () => {
    try {
      const nextMarkets = await fetchFuturesMarkets();
      const now = Date.now();
      setMarkets(nextMarkets);
      setState((previous) => processFuturesPaperSnapshot(previous, nextMarkets, [], now));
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
    const timer = window.setInterval(refresh, 15000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  useEffect(() => {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); }
    catch { setError("Futures sanal kayıt tarayıcıya kaydedilemedi. Tarayıcı depolama alanını kontrol et."); }
  }, [state]);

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
    setState((previous) => closeFuturesPaperPosition(previous, position.id, live.markPrice, "MANUAL", Date.now()));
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
      <span className="futures-price">{market ? money(market.markPrice, market.markPrice < 1 ? 5 : 2) : "—"} USDT</span>
      <span className="futures-updated">{updatedAt ? "Güncellendi " + new Date(updatedAt).toLocaleTimeString("tr-TR") : "Veri bekleniyor"}</span>
      <button className="secondary-button" onClick={refresh} disabled={loading}>↻ Yenile</button>
    </div>
    {loading && <div className="empty-state">Binance USDⓈ-M Futures verileri yükleniyor…</div>}
    {error && <div className="alert error-alert">{error}</div>}
    <div className="futures-order-actions">
      <button className="primary-button futures-long" onClick={() => open("LONG")} disabled={!state.enabled || !market}>LONG sanal aç</button>
      <button className="primary-button futures-short" onClick={() => open("SHORT")} disabled={!state.enabled || !market}>SHORT sanal aç</button>
      <span>Varsayılan plan: %1,5 stop · %1,5 TP1 · %3 TP2 · işlem başına %0,5 risk bütçesi</span>
    </div>
    {notice && <div className="notice">{notice}</div>}
    <div className="paper-subheading"><strong>Açık Futures pozisyonları</strong><span>{state.positions.length} / {state.settings.maxOpenPositions}</span></div>
    {state.positions.length ? <div className="paper-table-wrap"><table className="paper-table">
      <thead><tr><th>Sözleşme</th><th>Yön</th><th>Giriş / Mark</th><th>Kaldıraç</th><th>Teminat</th><th>Likidasyon tahmini</th><th>Açık PnL</th><th></th></tr></thead>
      <tbody>{state.positions.map((position) => {
        const pnl = (position.markPrice - position.entryPrice) * (position.side === "LONG" ? 1 : -1) * position.remainingQty;
        return <tr key={position.id}>
          <td>{position.symbol}</td><td className={position.side === "LONG" ? "positive" : "negative"}>{position.side}</td>
          <td>{money(position.entryPrice, 4)} / {money(position.markPrice, 4)}</td>
          <td>{position.leverage}x</td><td>{money(position.isolatedWallet, 3)} USDT</td>
          <td>{position.liquidationPrice ? money(position.liquidationPrice, 4) : "—"}</td>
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
    <div className="paper-safety-note">Likidasyon fiyatı bakım marjı varsayımıyla yapılan tahmindir; Binance'in sözleşme risk kademeleri ve gerçek likidasyon hesabıyla birebir aynı değildir. Mum içindeki stop ve hedef çakışmalarında simülatör önce stop varsayımını uygular. Bu panel şu aşamada kullanıcı tarafından tetiklenen sanal LONG/SHORT işlemlerini ve otomatik sanal çıkışları destekler; otomatik strateji sinyali ve Futures tarihsel backtest henüz bağlı değildir.</div>
  </section>;
}
