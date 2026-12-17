import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { evaluateMarket } from "./strategy/scanner.js";
import {
  FUTURES_PAPER_DEFAULTS,
  createFuturesPaperState,
  getFuturesPaperMetrics,
  processFuturesPaperSnapshot,
  closeFuturesPaperPosition
} from "./strategy/futuresPaperTrading.js";
import "./FuturesPaperPanel.css";

const STORAGE_KEY = "ai-trading-paper-usdm-v1";
const LEVERAGE_OPTIONS = [1, 2, 3, 5];
const money = (value, digits = 2) => Number.isFinite(value)
  ? new Intl.NumberFormat("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value)
  : "—";
const signed = (value) => (value > 0 ? "+" : "") + money(value, 3);

function loadState() {
  const fallback = createFuturesPaperState();
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
    if (!saved || saved.version !== 1 || saved.mode !== "PAPER_ONLY" ||
        saved.marketType !== "FUTURES" || !Array.isArray(saved.positions) ||
        !Array.isArray(saved.trades) || !Array.isArray(saved.events)) return fallback;
    const leverage = LEVERAGE_OPTIONS.includes(Number(saved.settings?.leverage))
      ? Number(saved.settings.leverage) : FUTURES_PAPER_DEFAULTS.leverage;
    return {
      ...fallback,
      ...saved,
      mode: "PAPER_ONLY",
      marketType: "FUTURES",
      settings: {
        ...fallback.settings,
        leverage,
        maxLeverage: FUTURES_PAPER_DEFAULTS.maxLeverage,
        riskPerTrade: FUTURES_PAPER_DEFAULTS.riskPerTrade,
        dailyLossLimit: FUTURES_PAPER_DEFAULTS.dailyLossLimit,
        allowShort: true
      },
      positions: saved.positions.slice(0, 5),
      trades: saved.trades.slice(0, 100),
      events: saved.events.slice(0, 200)
    };
  } catch {
    return fallback;
  }
}

export default function FuturesPaperPanel() {
  const [state, setState] = useState(loadState);
  const [snapshot, setSnapshot] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [lastUpdated, setLastUpdated] = useState(null);
  const inFlight = useRef(false);
  const marketsRef = useRef([]);

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); }
    catch { setError("Sanal hesap tarayıcı belleğine kaydedilemedi."); }
  }, [state]);

  const refresh = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      const response = await fetch("/api/futures/market", {
        credentials: "same-origin",
        cache: "no-store",
        headers: { Accept: "application/json" }
      });
      if (!response.ok) throw new Error("Futures piyasa verisi alınamadı (HTTP " + response.status + ").");
      const payload = await response.json();
      if (payload?.market !== "BINANCE_USDM_FUTURES" ||
          payload?.safety?.mode !== "PAPER_ONLY" ||
          payload?.safety?.realOrdersEnabled !== false ||
          !Array.isArray(payload?.symbols) || payload.symbols.length !== 4 ||
          payload.symbols.some((market) =>
            !market?.symbol || !Number.isFinite(market.markPrice) ||
            !Number.isFinite(market.markObservedAt) ||
            !Array.isArray(market.candles) || market.candles.length === 0 ||
            !Array.isArray(market.markCandles) || market.markCandles.length === 0 ||
            !Array.isArray(market.funding) || !market.timeframes ||
            !["5m", "15m", "1h", "4h"].every((timeframe) => market.timeframes[timeframe])
          )) {
        throw new Error("Futures piyasa verisi güvenlik/doğrulama kontrolünden geçmedi.");
      }
      const markets = payload.symbols;
      const signals = markets.map((market) => evaluateMarket(market, { allowShort: true }));
      const now = Date.now();
      marketsRef.current = markets;
      setSnapshot(payload);
      setLastUpdated(now);
      setState((previous) => processFuturesPaperSnapshot(previous, markets, signals, now));
      setError("");
    } catch (cause) {
      setError(cause?.message || "Futures verisi alınırken beklenmeyen hata oluştu.");
    } finally {
      setLoading(false);
      inFlight.current = false;
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => { void refresh(); }, 15000);
    return () => clearInterval(timer);
  }, [refresh]);

  const prices = useMemo(() => Object.fromEntries(
    (snapshot?.symbols || []).map((market) => [market.symbol, market.markPrice])
  ), [snapshot]);
  const metrics = useMemo(() => getFuturesPaperMetrics(state, prices), [state, prices]);
  const dataGapEvent = state.positions.some((position) => position.dataGapPaused) ? (state.events.find((event) => event.type === "DATA_GAP_PAUSE") || null) : null;
  const dataGapEvent = state.events.find((event) => event.type === "DATA_GAP_PAUSE");
  const signals = snapshot?.symbols?.map((market) => ({
    symbol: market.symbol,
    ...evaluateMarket(market, { allowShort: true })
  })) || [];

  const toggleEnabled = () => setState((previous) => ({
    ...previous,
    enabled: !previous.enabled
  }));

  const changeLeverage = (value) => {
    const leverage = Number(value);
    if (!LEVERAGE_OPTIONS.includes(leverage)) return;
    setState((previous) => ({
      ...previous,
      settings: { ...previous.settings, leverage }
    }));
  };

  const closePosition = (symbol) => {
    const market = marketsRef.current.find((item) => item.symbol === symbol);
    if (!market) return;
    setState((previous) => closeFuturesPaperPosition(previous, symbol, market, Date.now()));
  };

  const resetAccount = () => {
    if (state.positions.length) return;
    setState(createFuturesPaperState({ leverage: state.settings.leverage }));
  };

  return <section className="futures-paper-panel">
    <div className="fpp-heading">
      <div>
        <div className="fpp-eyebrow">BINANCE USDⓈ-M · VIRTUAL ACCOUNT</div>
        <h2>Futures Paper Trading</h2>
        <p>Long / Short · İzole marjin · Gerçek emir ve para hareketi kapalı</p>
      </div>
      <span className="fpp-mode">PAPER ONLY</span>
    </div>

    <div className="fpp-toolbar">
      <div className="fpp-control">
        <label htmlFor="fpp-leverage">Sanal kaldıraç</label>
        <select id="fpp-leverage" value={state.settings.leverage} onChange={(event) => changeLeverage(event.target.value)}>
          {LEVERAGE_OPTIONS.map((value) => <option key={value} value={value}>{value}x</option>)}
        </select>
      </div>
      <div className="fpp-risk-copy">
        <span>İşlem riski <strong>%0,5</strong></span>
        <span>Günlük kayıp kilidi <strong>%1,5</strong></span>
        <span>Yön <strong>LONG + SHORT</strong></span>
      </div>
      <div className="fpp-actions">
        <button className={state.enabled ? "fpp-stop" : "fpp-start"} onClick={toggleEnabled}>
          {state.enabled ? "Paper otomatiğini durdur" : "Paper otomatiğini başlat"}
        </button>
        <button className="fpp-reset" onClick={resetAccount} disabled={state.positions.length > 0}>Hesabı sıfırla</button>
      </div>
    </div>

    {error && <div className="fpp-error">{error}</div>}
    {dataGapEvent && <div className="fpp-error">Veri boşluğu tespit edildi. Sanal motor durduruldu; açık pozisyonu kontrol edip manuel kapatmalısın. {dataGapEvent.message}</div>}
    {dataGapEvent && state.positions.length > 0 && <div className="fpp-error">Veri boşluğu algılandı; otomatik Futures yönetimi durduruldu. Açık pozisyonları kontrol et ve gerekirse manuel kapat.</div>}
    <div className="fpp-status">
      <span className={state.enabled ? "fpp-dot active" : "fpp-dot"} />
      {state.enabled ? "Sanal sinyal motoru açık" : "Sanal sinyal motoru kapalı"}
      <span>·</span>
      {loading ? "Piyasa verisi yükleniyor…" : lastUpdated ? "Son güncelleme " + new Date(lastUpdated).toLocaleTimeString("tr-TR") : "Veri bekleniyor"}
    </div>

    <div className="fpp-metrics">
      <div><small>ÖZKAYNAK</small><strong>{money(metrics.equity)} USDT</strong></div>
      <div><small>KULLANILABİLİR BAKİYE</small><strong>{money(metrics.balance)} USDT</strong></div>
      <div><small>İZOLE MARJİN</small><strong>{money(metrics.isolatedMargin)} USDT</strong></div>
      <div><small>AÇIK PNL</small><strong className={metrics.unrealizedPnl >= 0 ? "fpp-positive" : "fpp-negative"}>{signed(metrics.unrealizedPnl)} USDT</strong></div>
      <div><small>GERÇEKLEŞEN PNL</small><strong className={metrics.realizedPnl >= 0 ? "fpp-positive" : "fpp-negative"}>{signed(metrics.realizedPnl)} USDT</strong></div>
      <div><small>DRAWDOWN</small><strong>{money(metrics.drawdownPct)}%</strong></div>
    </div>

    <div className="fpp-columns">
      <div>
        <div className="fpp-subhead"><strong>Futures sinyalleri</strong><span>4 USDT sözleşmesi</span></div>
        <div className="fpp-signals">
          {signals.map((signal) => <div className="fpp-signal" key={signal.symbol}>
            <strong>{signal.symbol.replace("USDT", "")}</strong>
            <span className={signal.decision === "LONG" ? "fpp-positive" : signal.decision === "SHORT" ? "fpp-negative" : ""}>{signal.decision}</span>
            <small>Skor {signal.score}</small>
          </div>)}
        </div>
      </div>
      <div>
        <div className="fpp-subhead"><strong>Açık sanal pozisyonlar</strong><span>{state.positions.length} / {state.settings.maxOpenPositions}</span></div>
        {state.positions.length ? <div className="fpp-positions">
          {state.positions.map((position) => <div className="fpp-position" key={position.id}>
            <div><strong>{position.symbol}</strong><span className={position.side === "LONG" ? "fpp-positive" : "fpp-negative"}>{position.side} · {position.leverage}x</span></div>
            <small>Giriş {money(position.entry, position.entry < 10 ? 5 : 2)} · Likidasyon tahmini {money(position.liquidationPrice, position.liquidationPrice < 10 ? 5 : 2)}</small>
            <small>Marjin {money(position.margin)} USDT · Miktar {money(position.remainingQty, 6)}</small>
            <button onClick={() => closePosition(position.symbol)}>Sanal pozisyonu kapat</button>
          </div>)}
        </div> : <div className="fpp-empty">Açık sanal pozisyon bulunmuyor.</div>}
      </div>
    </div>

    <div className="fpp-subhead"><strong>Son işlemler</strong><span>{metrics.closedTrades} kapanan işlem</span></div>
    {state.trades.length ? <div className="fpp-table-wrap"><table className="fpp-table">
      <thead><tr><th>Sözleşme</th><th>Yön</th><th>Giriş</th><th>Çıkış</th><th>Net PnL</th><th>Sonuç</th></tr></thead>
      <tbody>{state.trades.slice(0, 8).map((trade) => <tr key={trade.id}>
        <td>{trade.symbol}</td><td>{trade.side}</td>
        <td>{money(trade.entryPrice, 3)}</td><td>{trade.exitPrice ? money(trade.exitPrice, 3) : "—"}</td>
        <td className={trade.netPnl >= 0 ? "fpp-positive" : "fpp-negative"}>{signed(trade.netPnl)}</td>
        <td>{trade.status === "OPEN" ? "Açık" : trade.exitReason}</td>
      </tr>)}</tbody>
    </table></div> : <div className="fpp-empty">Henüz sanal Futures işlemi oluşmadı.</div>}

    <div className="fpp-disclaimer">Bu panel yalnızca sanal işlemleri kaydeder. Kaldıraç ve likidasyon seviyeleri simülasyon varsayımlarıdır; Binance bakım marjı kademelerinin birebir karşılığı değildir. Tarayıcı açık olmalı; veri akışı veya internet kesilirse pozisyon yönetimi durur.</div>
  </section>;
}
