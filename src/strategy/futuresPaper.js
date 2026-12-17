/**
 * Binance USDⓈ-M Futures isolated-margin paper simulator.
 * Virtual funds only. Liquidation is an estimate using a configurable
 * maintenance-margin rate; it is not an exchange liquidation guarantee.
 */
export const FUTURES_PAPER_DEFAULTS = Object.freeze({
  startingBalance: 100,
  leverage: 5,
  marginMode: "ISOLATED",
  feeRate: 0.0005,
  slippageRate: 0.0002,
  maintenanceMarginRate: 0.005,
  fundingRate: 0,
  maxRiskPerTrade: 0.01
});

const finitePositive = (n) => Number.isFinite(n) && n > 0;
const round = (n, digits = 8) => Number(n.toFixed(digits));

export function createFuturesPaperState(overrides = {}) {
  const settings = { ...FUTURES_PAPER_DEFAULTS, ...overrides };
  if (settings.marginMode !== "ISOLATED") throw new Error("Yalnızca ISOLATED marjin desteklenir.");
  if (!Number.isFinite(settings.leverage) || settings.leverage < 1 || settings.leverage > 20) {
    throw new Error("Kaldıraç 1x ile 20x arasında olmalı.");
  }
  return {
    version: 1,
    mode: "FUTURES_PAPER_ONLY",
    enabled: false,
    settings,
    initialBalance: settings.startingBalance,
    balance: settings.startingBalance,
    positions: [],
    trades: [],
    events: [],
    createdAt: new Date().toISOString()
  };
}

export function estimateFuturesLiquidationPrice({
  entryPrice, side, leverage, maintenanceMarginRate = 0.005
}) {
  if (!finitePositive(entryPrice) || !["LONG", "SHORT"].includes(side)
    || !finitePositive(leverage) || leverage < 1 || leverage > 20
    || !Number.isFinite(maintenanceMarginRate) || maintenanceMarginRate < 0 || maintenanceMarginRate >= 1) {
    throw new Error("Likidasyon hesabı için parametreler geçersiz.");
  }
  const fraction = 1 / leverage;
  const price = side === "LONG"
    ? entryPrice * (1 - fraction + maintenanceMarginRate)
    : entryPrice * (1 + fraction - maintenanceMarginRate);
  return round(price, 8);
}

export function calculateFuturesPnl({ side, entryPrice, markPrice, quantity }) {
  if (!["LONG", "SHORT"].includes(side) || ![entryPrice, markPrice, quantity].every(finitePositive)) {
    throw new Error("PnL hesabı için parametreler geçersiz.");
  }
  return round((markPrice - entryPrice) * quantity * (side === "LONG" ? 1 : -1), 8);
}

export function openFuturesPaperPosition(state, {
  symbol, side, entryPrice, stopPrice, targetPrice, margin, leverage = state.settings.leverage,
  now = Date.now()
}) {
  if (state.mode !== "FUTURES_PAPER_ONLY") throw new Error("Gerçek hesap durumu simülatöre aktarılamaz.");
  if (!state.enabled) throw new Error("Paper işlem motoru kapalı.");
  if (typeof symbol !== "string" || !symbol.trim() || !["LONG", "SHORT"].includes(side)
    || ![entryPrice, margin, leverage].every(finitePositive) || leverage > 20
    || !finitePositive(stopPrice) || !finitePositive(targetPrice)) throw new Error("Pozisyon parametreleri geçersiz.");
  if (side === "LONG" ? !(stopPrice < entryPrice && targetPrice > entryPrice)
    : !(stopPrice > entryPrice && targetPrice < entryPrice)) throw new Error("Stop/hedef yönü pozisyonla uyumsuz.");
  if (state.positions.some((p) => p.symbol === symbol)) throw new Error("Bu sembolde zaten açık paper pozisyon var.");
  if (margin > state.balance) throw new Error("Yetersiz sanal bakiye.");
  const notional = margin * leverage;
  const quantity = notional / entryPrice;
  const entryFill = entryPrice * (side === "LONG" ? 1 + state.settings.slippageRate : 1 - state.settings.slippageRate);
  const fee = notional * state.settings.feeRate;
  if (margin + fee > state.balance) throw new Error("Teminat ve giriş komisyonu için bakiye yetersiz.");
  const liquidationPrice = estimateFuturesLiquidationPrice({
    entryPrice: entryFill, side, leverage,
    maintenanceMarginRate: state.settings.maintenanceMarginRate
  });
  const position = {
    id: "fpaper-" + now + "-" + state.positions.length,
    symbol, side, margin: round(margin, 8), leverage,
    notional: round(notional, 8), quantity: round(quantity, 12),
    entryPrice: round(entryFill, 8), markPrice: entryPrice,
    stopPrice, targetPrice, liquidationPrice,
    entryFee: round(fee, 8), fundingPaid: 0, openedAt: new Date(now).toISOString()
  };
  const next = structuredClone(state);
  next.balance = round(next.balance - margin - fee, 8);
  next.positions.push(position);
  next.trades.unshift({ ...position, status: "OPEN", realizedPnl: 0 });
  next.events.unshift({ type: "PAPER_ENTRY", symbol, side, at: position.openedAt });
  return next;
}

export function closeFuturesPaperPosition(state, positionId, exitPrice, reason = "MANUAL", now = Date.now()) {
  if (!finitePositive(exitPrice)) throw new Error("Çıkış fiyatı geçersiz.");
  const next = structuredClone(state);
  const position = next.positions.find((p) => p.id === positionId);
  if (!position) throw new Error("Açık paper pozisyon bulunamadı.");
  const exitFill = exitPrice * (position.side === "LONG" ? 1 - next.settings.slippageRate : 1 + next.settings.slippageRate);
  const grossPnl = calculateFuturesPnl({ side: position.side, entryPrice: position.entryPrice, markPrice: exitFill, quantity: position.quantity });
  const exitFee = position.quantity * exitFill * next.settings.feeRate;
  const netPnl = round(grossPnl - position.entryFee - exitFee - position.fundingPaid, 8);
  next.balance = round(next.balance + position.margin + grossPnl - exitFee, 8);
  next.positions = next.positions.filter((p) => p.id !== positionId);
  const trade = next.trades.find((t) => t.id === positionId);
  if (trade) Object.assign(trade, {
    status: "CLOSED", exitPrice: round(exitFill, 8), grossPnl,
    exitFee: round(exitFee, 8), netPnl, reason, closedAt: new Date(now).toISOString()
  });
  next.events.unshift({ type: "PAPER_EXIT", symbol: position.symbol, reason, netPnl, at: new Date(now).toISOString() });
  return next;
}

export function markFuturesPaperPositions(state, markPrices, fundingRate = state.settings.fundingRate) {
  const next = structuredClone(state);
  next.positions = next.positions.map((p) => {
    const markPrice = Number(markPrices[p.symbol]);
    if (!finitePositive(markPrice)) return p;
    const funding = p.notional * fundingRate * (p.side === "LONG" ? 1 : -1);
    const updated = { ...p, markPrice, fundingPaid: round(p.fundingPaid + funding, 8) };
    return updated;
  });
  return next;
}

export function getFuturesPaperMetrics(state) {
  const unrealizedPnl = state.positions.reduce((sum, p) =>
    sum + calculateFuturesPnl({ side: p.side, entryPrice: p.entryPrice, markPrice: p.markPrice, quantity: p.quantity })
      - p.fundingPaid, 0);
  const usedMargin = state.positions.reduce((sum, p) => sum + p.margin, 0);
  return {
    balance: round(state.balance, 4),
    usedMargin: round(usedMargin, 4),
    unrealizedPnl: round(unrealizedPnl, 4),
    equity: round(state.balance + usedMargin + unrealizedPnl, 4),
    openPositions: state.positions.length,
    closedTrades: state.trades.filter((t) => t.status === "CLOSED").length
  };
}
