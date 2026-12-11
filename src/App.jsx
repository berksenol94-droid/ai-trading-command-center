import { useCallback, useEffect, useMemo, useState } from "react";
import { calculateIndicators } from "../server/indicators.js";
import { evaluateMarket } from "./strategy/scanner.js";
import { createPaperState, getPaperMetrics, processPaperSnapshot, closePaperPosition } from "./strategy/paperTrading.js";

const SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT"];
const currency = (value, digits = 2) =>
  value == null || !Number.isFinite(value) ? "—"
    : new Intl.NumberFormat("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);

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
  const [storageReady] = useState(() => {
    try { const key = "__paper_storage_test__"; localStorage.setItem(key, "1"); localStorage.removeItem(key); return true; }
    catch { return false; }
  });

  const loadMarket = useCallback(async () => {
    setRefreshing(true);
    try {
      const timeframes = ["5m", "15m", "1h", "4h"];
      const symbols = await Promise.all(SYMBOLS.map(async (symbol) => {
        const frames = await Promise.all(timeframes.map(async (interval) => {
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
        }));
        const framesByTime = Object.fromEntries(frames);
        const trend = (frame) => frame.ema20 == null || frame.ema50 == null ? "UNKNOWN" : frame.ema20 > frame.ema50 ? "UP" : frame.ema20 < frame.ema50 ? "DOWN" : "FLAT";
        return {
          symbol,
          price: framesByTime["5m"].indicators.price,
          trend1h: trend(framesByTime["1h"].indicators),
          trend4h: trend(framesByTime["4h"].indicators),
          indicators: framesByTime["15m"].indicators,
          candles: framesByTime["5m"].candles,
          timeframes: Object.fromEntries(timeframes.map((tf) => [tf, framesByTime[tf].indicators]))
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
  useEffect(() => {
    try { localStorage.setItem("ai-trading-paper-v1", JSON.stringify(paperState)); setPaperStorageError(""); }
    catch { setPaperStorageError("Tarayıcı depolaması kullanılamıyor. Güvenlik için yeni paper işlemleri devre dışı bırakılmalıdır."); }
  }, [paperState]);
  useEffect(() => {
    loadMarket(); loadHealth();
    const timer = window.setInterval(() => { loadMarket(); loadHealth(); }, 30000);
    return () => window.clearInterval(timer);
  }, [loadMarket, loadHealth]);

  const selected = snapshot?.symbols?.find((item) => item.symbol === selectedSymbol);
  const radarResults = useMemo(() => (snapshot?.symbols || []).map((market) => evaluateMarket(market)), [snapshot]);
  const selectedSignal = radarResults.find((item) => item.symbol === selectedSymbol);
  const paperPrices = Object.fromEntries((snapshot?.symbols || []).map((market) => [market.symbol, market.price]));
  const paperMetrics = getPaperMetrics(paperState, paperPrices);
  const togglePaper = () => setPaperState((previous) => ({ ...previous, enabled: !previous.enabled }));
  const resetPaper = () => { if (window.confirm("Sanal bakiye, açık pozisyonlar ve işlem geçmişi sıfırlansın mı?")) setPaperState(createPaperState()); };
  const runAnalysis = async () => {
    setAiLoading(true); setAiError(""); setAnalysis(null);
    try {
      const response = await fetch("/api/ai/analyze", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ symbol: selectedSymbol, market: selected }) });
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
    <section className="safety-strip"><div className="safety-icon">✓</div><div><strong>Güvenli test modu</strong><span>Binance hesabına bağlanmaz. Emir, para transferi veya çekim yapmaz. Bütün analizler public piyasa verisiyle sınırlıdır. Otomatik paper işlemleri sanal bakiye üzerinde çalışır; gerçek emir göndermez.</span></div></section>
    {error && <div className="alert error-alert"><strong>Veri bağlantısı kurulamadı:</strong> {error}</div>}
    <section className="section-block"><div className="section-heading"><div><div className="eyebrow">WATCHLIST</div><h2>Takip edilen piyasalar</h2></div><span className="muted">{snapshot?.source || "Binance public API"}</span></div><div className="market-grid">{SYMBOLS.map((symbol) => {
      const item = snapshot?.symbols?.find((entry) => entry.symbol === symbol); const active = selectedSymbol === symbol;
      return <button key={symbol} className={"market-card" + (active ? " active" : "")} onClick={() => { setSelectedSymbol(symbol); setAnalysis(null); setAiError(""); }}>
        <div className="card-top"><span className="coin-symbol">{symbol.replace("USDT", "")}<small>/ USDT</small></span><span className="select-mark">{active ? "●" : "○"}</span></div>
        <strong className="market-price">{item ? currency(item.price, item.price < 10 ? 4 : 2) : loading ? "Yükleniyor…" : "—"}</strong>
        <div className="card-bottom"><span>1s trend</span><span className={"trend " + (item?.trend1h === "UP" ? "up" : item?.trend1h === "DOWN" ? "down" : "")}>{item ? trendLabel(item.trend1h) : "—"}</span></div>
      </button>;
    })}</div></section>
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
      <div className="signal-reasons">{selectedSignal.reasons.map((reason, index) => <div key={index}>{reason}</div>)}</div>
      <p className="signal-invalidation"><strong>Senaryo geçersizliği:</strong> {selectedSignal.invalidation}</p>
      {selectedSignal.tradePlan && <div className="plan-grid"><Metric label="REFERANS GİRİŞ" value={currency(selectedSignal.tradePlan.entry, 2)} /><Metric label="STOP REFERANSI" value={currency(selectedSignal.tradePlan.stop, 2)} /><Metric label="HEDEF 1" value={currency(selectedSignal.tradePlan.target1, 2)} /><Metric label="HEDEF 2" value={currency(selectedSignal.tradePlan.target2, 2)} /></div>}
    </section>}
    <section className="panel paper-panel">
      <div className="section-heading"><div><div className="eyebrow">SIMULATED EXECUTION ENGINE</div><h2>Paper trading masası</h2></div><span className="decision-chip signal-wait">GERÇEK PARA YOK</span></div>
      <div className="paper-toolbar"><div><strong>{paperState.enabled ? "OTOMATİK PAPER AÇIK" : "OTOMATİK PAPER KAPALI"}</strong><small>Yalnızca sanal bakiye · 100 USDT başlangıç</small></div><div className="paper-actions"><button className={paperState.enabled ? "secondary-button danger-button" : "primary-button"} onClick={togglePaper} disabled={!storageReady || Boolean(paperStorageError)}>{paperState.enabled ? "Otomatiği durdur" : "Paper otomatiği başlat"}</button><button className="secondary-button" onClick={resetPaper}>Sıfırla</button></div></div>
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
      </div>
      <div className="paper-subheading"><strong>Açık sanal pozisyonlar</strong><span>{paperState.positions.length} / {paperState.settings.maxOpenPositions}</span></div>
      {paperState.positions.length ? <div className="paper-position-list">{paperState.positions.map((position) => {
        const mark = paperPrices[position.symbol] || position.lastPrice;
        const move = (mark - position.entry) * (position.side === "LONG" ? 1 : -1) * position.remainingQty;
        return <div className="paper-position" key={position.id}><div><strong>{position.symbol} · {position.side}</strong><small>{position.target1Done ? "TP1 alındı · stop girişte" : "İlk hedef bekleniyor"}</small></div><div><small>Giriş / Son</small><b>{currency(position.entry, 2)} / {currency(mark, 2)}</b></div><div><small>Kalan miktar</small><b>{currency(position.remainingQty, 5)}</b></div><div><small>Açık PnL</small><b className={move >= 0 ? "positive" : "negative"}>{move >= 0 ? "+" : ""}{currency(move, 3)} USDT</b></div><button className="secondary-button close-position" onClick={() => setPaperState((previous) => closePaperPosition(previous, position.symbol, paperPrices[position.symbol] || position.lastPrice))}>Pozisyonu kapat</button></div>;
      })}</div> : <div className="empty-state paper-empty">Açık sanal pozisyon yok. Otomatik paper motorunu açarsan teyitli sinyallerde sanal işlemler başlar.</div>}
      <div className="paper-subheading"><strong>İşlem günlüğü</strong><span>Son 10 kayıt</span></div>
      {paperState.trades.length ? <div className="paper-table-wrap"><table className="paper-table"><thead><tr><th>Varlık</th><th>Yön</th><th>Giriş</th><th>Çıkış</th><th>Net PnL</th><th>Durum</th></tr></thead><tbody>{paperState.trades.slice(0,10).map((trade) => <tr key={trade.id}><td>{trade.symbol}</td><td>{trade.side}</td><td>{currency(trade.entryPrice,2)}</td><td>{trade.exitPrice ? currency(trade.exitPrice,2) : "—"}</td><td className={trade.netPnl >= 0 ? "positive" : "negative"}>{trade.netPnl >= 0 ? "+" : ""}{currency(trade.netPnl,3)}</td><td>{trade.status === "OPEN" ? "Açık" : trade.exitReason || "Kapalı"}</td></tr>)}</tbody></table></div> : <div className="empty-state paper-empty">Henüz paper işlem kaydı yok.</div>}
      <div className="paper-safety-note">Risk varsayılanları: işlem başına %0,5 özkaynak riski · günlük %1,5 kayıp kilidi · en fazla 3x simülasyon kaldıraç · giriş/çıkış komisyonu ve kayma varsayımı. Bu motor yalnızca bu panel açıkken, tarayıcı 30 saniyede bir veri yenilerken çalışır; 7/24 sunucu botu değildir.</div>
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
    <footer className="footer"><span>AI TRADING COMMAND CENTER <b>v0.2.0</b></span><span>Paper simulation only · No live execution</span></footer>
  </main>;
}
export default App;