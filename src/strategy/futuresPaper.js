/**
 * Binance USDⓈ-M Futures isolated-margin paper simulator.
 * Virtual funds only. Liquidation is an estimate using a configurable
 * maintenance-margin rate; it is not an exchange liquidation guarantee.
 */
export const FUTURES_PAPER_DEFAULTS = Object.freeze({
  startingBalance: 100, leverage: 5, marginMode: "ISOLATED",
  feeRate: 0.0005, slippageRate: 0.0002,
  maintenanceMarginRate: 0.005, fundingRate: 0, maxRiskPerTrade: 0.01
});
const finitePositive = (n) => Number.isFinite(n) && n > 0;
const round = (n, digits = 8) => Number(n.toFixed(digits));

export function createFuturesPaperState(overrides = {}) {
  const settings = { ...FUTURES_PAPER_DEFAULTS, ...overrides };
  if (settings.marginMode !== "ISOLATED") throw new Error("Yalnızca ISOLATED marjin desteklenir.");
  if (!Number.isFinite(settings.leverage) || settings.leverage < 1 || settings.leverage > 20) throw new Error("Kaldıraç 1x ile 20x arasında olmalı.");
  if (!finitePositive(settings.startingBalance) || !finitePositive(settings.feeRate) || settings.slippageRate < 0) throw new Error("Paper ayarları geçersiz.");
  return {
    version: 1, mode: "FUTURES_PAPER_ONLY", enabled: false, settings,
    initialBalance: settings.startingBalance, balance: settings.startingBalance,
    positions: [], trades: [], events: [], fundingEventIds: [], createdAt: new Date().toISOString()
  };
}

export function estimateFuturesLiquidationPrice({ entryPrice, side, leverage, maintenanceMarginRate = 0.005 }) {
  if (!finitePositive(entryPrice) || !["LONG", "SHORT"].includes(side) || !finitePositive(leverage)
    || leverage < 1 || leverage > 20 || !Number.isFinite(maintenanceMarginRate)
    || maintenanceMarginRate < 0 || maintenanceMarginRate >= 1) throw new Error("Likidasyon hesabı için parametreler geçersiz.");
  const fraction = 1 / leverage;
  return round(entryPrice * (side === "LONG" ? 1 - fraction + maintenanceMarginRate : 1 + fraction - maintenanceMarginRate), 8);
}

export function calculateFuturesPnl({ side, entryPrice, markPrice, quantity }) {
  if (!["LONG", "SHORT"].includes(side) || ![entryPrice, markPrice, quantity].every(finitePositive)) throw new Error("PnL hesabı için parametreler geçersiz.");
  return round((markPrice - entryPrice) * quantity * (side === "LONG" ? 1 : -1), 8);
}

export function openFuturesPaperPosition(state, { symbol, side, entryPrice, stopPrice, targetPrice, margin, leverage = state.settings.leverage, now = Date.now() }) {
  if (state.mode !== "FUTURES_PAPER_ONLY") throw new Error("Gerçek hesap durumu simülatöre aktarılamaz.");
  if (!state.enabled) throw new Error("Paper işlem motoru kapalı.");
  if (typeof symbol !== "string" || !symbol.trim() || !["LONG", "SHORT"].includes(side)
    || ![entryPrice, margin, leverage, stopPrice, targetPrice].every(finitePositive) || leverage < 1 || leverage > 20) throw new Error("Pozisyon parametreleri geçersiz.");
  if (side === "LONG" ? !(stopPrice < entryPrice && targetPrice > entryPrice) : !(stopPrice > entryPrice && targetPrice < entryPrice)) throw new Error("Stop/hedef yönü pozisyonla uyumsuz.");
  if (state.positions.some((p) => p.symbol === symbol)) throw new Error("Bu sembolde zaten açık paper pozisyon var.");
  if (margin > state.balance) throw new Error("Yetersiz sanal bakiye.");
  const notional = margin * leverage;
  const quantity = notional / entryPrice;
  const entryFill = entryPrice * (side === "LONG" ? 1 + state.settings.slippageRate : 1 - state.settings.slippageRate);
  const fee = notional * state.settings.feeRate;
  if (margin + fee > state.balance) throw new Error("Teminat ve giriş komisyonu için bakiye yetersiz.");
  const id = "fpaper-" + now + "-" + state.positions.length;
  const position = {
    id, symbol, side, margin: round(margin), leverage, notional: round(notional), quantity: round(quantity, 12),
    entryPrice: round(entryFill), markPrice: entryPrice, stopPrice, targetPrice,
    liquidationPrice: estimateFuturesLiquidationPrice({ entryPrice: entryFill, side, leverage, maintenanceMarginRate: state.settings.maintenanceMarginRate }),
    entryFee: round(fee), fundingPaid: 0, openedAt: new Date(now).toISOString()
  };
  const next = structuredClone(state);
  next.balance = round(next.balance - margin - fee);
  next.positions.push(position);
  next.trades.unshift({ ...position, status: "OPEN", realizedPnl: 0 });
  next.events.unshift({ type: "PAPER_ENTRY", symbol, side, at: position.openedAt });
  return next;
}

export function applyFuturesFunding(state, fundingRate, fundingEventId) {
  if (!Number.isFinite(fundingRate) || typeof fundingEventId !== "string" || !fundingEventId) throw new Error("Funding oranı veya olay kimliği geçersiz.");
  const next = structuredClone(state);
  if (next.fundingEventIds.includes(fundingEventId)) return next;
  for (const p of next.positions) {
    const paid = p.notional * fundingRate * (p.side === "LONG" ? 1 : -1);
    p.fundingPaid = round(p.fundingPaid + paid);
    next.balance = round(next.balance - paid);
  }
  next.fundingEventIds.push(fundingEventId);
  next.fundingEventIds = next.fundingEventIds.slice(-100);
  next.events.unshift({ type: "FUNDING", fundingRate, fundingEventId, at: new Date().toISOString() });
  return next;
}

export function markFuturesPaperPositions(state, markPrices) {
  const next = structuredClone(state);
  next.positions = next.positions.map((p) => {
    const markPrice = Number(markPrices[p.symbol]);
    return finitePositive(markPrice) ? { ...p, markPrice } : p;
  });
  return next;
}

export function closeFuturesPaperPosition(state, positionId, exitPrice, reason = "MANUAL", now = Date.now()) {
  if (!finitePositive(exitPrice)) throw new Error("Çıkış fiyatı geçersiz.");
  const next = structuredClone(state);
  const p = next.positions.find((item) => item.id === positionId);
  if (!p) throw new Error("Açık paper pozisyon bulunamadı.");
  const exitFill = exitPrice * (p.side === "LONG" ? 1 - next.settings.slippageRate : 1 + next.settings.slippageRate);
  const grossPnl = calculateFuturesPnl({ side: p.side, entryPrice: p.entryPrice, markPrice: exitFill, quantity: p.quantity });
  const exitFee = p.quantity * exitFill * next.settings.feeRate;
  const netPnl = round(grossPnl - p.entryFee - exitFee - p.fundingPaid);
  next.balance = round(next.balance + p.margin + grossPnl - exitFee);
  next.positions = next.positions.filter((item) => item.id !== positionId);
  const trade = next.trades.find((item) => item.id === positionId);
  if (trade) Object.assign(trade, { status: "CLOSED", exitPrice: round(exitFill), grossPnl, exitFee: round(exitFee), netPnl, reason, closedAt: new Date(now).toISOString() });
  next.events.unshift({ type: "PAPER_EXIT", symbol: p.symbol, reason, netPnl, at: new Date(now).toISOString() });
  return next;
}

export function getFuturesPaperMetrics(state) {
  const unrealizedPnl = state.positions.reduce((sum, p) => sum + calculateFuturesPnl({
    side: p.side, entryPrice: p.entryPrice, markPrice: p.markPrice, quantity: p.quantity
  }), 0);
  const usedMargin = state.positions.reduce((sum, p) => sum + p.margin, 0);
  return {
    balance: round(state.balance, 4), usedMargin: round(usedMargin, 4),
    unrealizedPnl: round(unrealizedPnl, 4),
    equity: round(state.balance + usedMargin + unrealizedPnl, 4),
    openPositions: state.positions.length,
    closedTrades: state.trades.filter((t) => t.status === "CLOSED").length
  };
}
