import {
  normalizeMaintenanceMarginBrackets,
  selectMaintenanceMarginBracket,
  calculateMaintenanceMargin,
  estimateTieredLiquidationPrice
} from "./futuresMaintenanceMargin.js";

/**
 * Isolated-margin Binance USDⓈ-M Futures paper simulator.
 * This module is deliberately disconnected from authenticated exchange endpoints.
 * It accepts public/fixture market snapshots and never submits exchange orders.
 */
export const FUTURES_PAPER_DEFAULTS = Object.freeze({
  startingBalance: 100,
  leverage: 5,
  maxLeverage: 5,
  marginMode: "ISOLATED",
  riskPerTrade: 0.005,
  dailyLossLimit: 0.015,
  feeRate: 0.0004,
  slippageRate: 0.0002,
  maintenanceMarginRate: 0.005,
  liquidationFeeRate: 0.01,
  maxDataAgeMs: 60_000,
  maxOpenPositions: 2,
  minNetRewardRisk: 1.5
});

const round = (value, digits = 8) => Number(Number(value).toFixed(digits));
const finitePositive = (value) => finiteNumericValue(value) && Number(value) > 0;
const finiteNumericValue = (value) => {
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "string" || value.trim() === "") return false;
  return Number.isFinite(Number(value));
};
const finiteNonNegative = (value) => finiteNumericValue(value) && Number(value) >= 0;
const dayKey = (time) => new Date(time).toISOString().slice(0, 10);
const id = () => globalThis.crypto?.randomUUID?.() || "futures-paper-" + Date.now() + "-" + Math.random().toString(36).slice(2, 9);

function record(state, type, message, details = {}) {
  state.events.unshift({ id: id(), at: new Date().toISOString(), type, message, ...details });
  state.events = state.events.slice(0, 200);
}

function validMarket(market, now, maxAgeMs) {
  const book = market?.book;
  const markObservedAt = Number(market?.markPriceObservedAt);
  return finitePositive(market?.markPrice) &&
    Number.isFinite(markObservedAt) && now >= markObservedAt &&
    now - markObservedAt <= maxAgeMs &&
    book && finitePositive(book.bestBid) && finitePositive(book.bestAsk) &&
    book.bestAsk > book.bestBid &&
    Number.isFinite(book.observedAt) && now >= book.observedAt &&
    now - book.observedAt <= maxAgeMs;
}

function validClosedCandle(candle, now, lastProcessedCloseTime = 0) {
  if (!candle || ![candle.open, candle.high, candle.low, candle.close, candle.closeTime]
    .every(finiteNumericValue)) return false;
  const open = Number(candle.open);
  const high = Number(candle.high);
  const low = Number(candle.low);
  const close = Number(candle.close);
  const closeTime = Number(candle.closeTime);
  return [open, high, low, close].every(Number.isFinite) &&
    Number.isSafeInteger(closeTime) &&
    open > 0 && high > 0 && low > 0 && close > 0 &&
    high >= Math.max(open, close, low) &&
    low <= Math.min(open, close, high) &&
    closeTime > Number(lastProcessedCloseTime || 0) &&
    closeTime <= now;
}

function normalizeQuantity(raw, price, filters) {
  if (!filters || !finiteNonNegative(filters.minPrice) || !finitePositive(filters.maxPrice) ||
      Number(price) < Number(filters.minPrice) || Number(price) > Number(filters.maxPrice) ||
      !finitePositive(filters.tickSize) || !finitePositive(filters.stepSize) ||
      !finitePositive(filters.minQty) || !finitePositive(filters.maxQty) ||
      !finitePositive(filters.minNotional) ||
      (filters.maxNotional != null && !finitePositive(filters.maxNotional)) ||
      !Number.isFinite(raw) || raw <= 0 || !finitePositive(price)) return null;
  const step = Number(filters.stepSize);
  const qty = Math.floor((raw + step * 1e-10) / step) * step;
  const decimals = Math.min(12, (String(step).split(".")[1] || "").length + 2);
  const quantity = Number(qty.toFixed(decimals));
  const notional = quantity * price;
  if (quantity < filters.minQty || quantity > filters.maxQty || notional < filters.minNotional ||
      (filters.maxNotional != null && notional > filters.maxNotional) ||
      quantity > raw + 1e-10) return null;
  return quantity;
}

export function estimateFuturesLiquidationPrice(position, maintenanceMarginRate = FUTURES_PAPER_DEFAULTS.maintenanceMarginRate, maintenanceMarginBrackets = null) {
  if (Array.isArray(maintenanceMarginBrackets) && maintenanceMarginBrackets.length) {
    return estimateTieredLiquidationPrice(position, maintenanceMarginBrackets, FUTURES_PAPER_DEFAULTS.liquidationFeeRate);
  }
  const qtyValue = position?.remainingQty;
  const entryValue = position?.entryPrice;
  const walletValue = position?.isolatedWallet;
  if (!["LONG", "SHORT"].includes(position?.side) ||
      !finitePositive(qtyValue) || !finitePositive(entryValue) ||
      !finiteNumericValue(walletValue) ||
      !finiteNumericValue(maintenanceMarginRate)) return null;
  const qty = Number(qtyValue);
  const entry = Number(entryValue);
  const wallet = Number(walletValue);
  if (!(maintenanceMarginRate >= 0 && maintenanceMarginRate < 1)) return null;
  const mmr = maintenanceMarginRate + FUTURES_PAPER_DEFAULTS.liquidationFeeRate;
  const raw = position.side === "LONG"
    ? (entry * qty - wallet) / (qty * (1 - mmr))
    : (wallet + entry * qty) / (qty * (1 + mmr));
  return Number.isFinite(raw) && raw > 0 ? round(raw, 8) : null;
}

export function createFuturesPaperState(overrides = {}) {
  const settings = { ...FUTURES_PAPER_DEFAULTS, ...overrides, marginMode: "ISOLATED" };
  settings.maxLeverage = Math.min(5, Math.max(1, Number(settings.maxLeverage) || 5));
  settings.leverage = Math.min(settings.maxLeverage, Math.max(1, Number(settings.leverage) || 5));
  return {
    version: 1,
    product: "BINANCE_USDM_FUTURES",
    mode: "PAPER_ONLY",
    marginMode: "ISOLATED",
    enabled: false,
    settings,
    initialBalance: settings.startingBalance,
    freeBalance: settings.startingBalance,
    day: dayKey(Date.now()),
    dayStartEquity: settings.startingBalance,
    peakEquity: settings.startingBalance,
    positions: [],
    trades: [],
    events: [],
    lastFundingTime: {},
    lastSignalCandleBySymbol: {},
    createdAt: new Date().toISOString()
  };
}

export function getFuturesPaperMetrics(state) {
  let unrealizedPnl = 0;
  let usedMargin = 0;
  let notional = 0;
  for (const p of state.positions) {
    const mark = Number(p.markPrice || p.entryPrice);
    const pnl = (mark - p.entryPrice) * (p.side === "LONG" ? 1 : -1) * p.remainingQty;
    unrealizedPnl += pnl;
    usedMargin += p.isolatedWallet;
    notional += mark * p.remainingQty;
  }
  const equity = state.freeBalance + usedMargin + unrealizedPnl;
  const peak = Math.max(Number(state.peakEquity || state.initialBalance), equity);
  const closed = state.trades.filter((t) => t.status === "CLOSED");
  return {
    freeBalance: round(state.freeBalance, 4),
    usedMargin: round(usedMargin, 4),
    notional: round(notional, 4),
    equity: round(equity, 4),
    unrealizedPnl: round(unrealizedPnl, 4),
    realizedPnl: round(closed.reduce((sum, t) => sum + Number(t.netPnl || 0), 0), 4),
    returnPct: round((equity / state.initialBalance - 1) * 100, 3),
    drawdownPct: round(peak > 0 ? (peak - equity) / peak * 100 : 0, 3),
    openPositions: state.positions.length,
    closedTrades: closed.length,
    winRatePct: closed.length ? round(closed.filter((t) => t.netPnl > 0).length / closed.length * 100, 2) : 0
  };
}

function closePosition(state, position, rawExit, reason, now) {
  const exitPrice = position.side === "LONG"
    ? rawExit * (1 - state.settings.slippageRate)
    : rawExit * (1 + state.settings.slippageRate);
  const grossPnl = (exitPrice - position.entryPrice) *
    (position.side === "LONG" ? 1 : -1) * position.remainingQty;
  const exitFee = Math.abs(exitPrice * position.remainingQty) * state.settings.feeRate;
  const liquidationFee = reason === "LIQUIDATION" ? Math.abs(exitPrice * position.remainingQty) * state.settings.liquidationFeeRate : 0;
  const released = Math.max(0, position.isolatedWallet + grossPnl - exitFee - liquidationFee);
  const netPnl = released + Number(position.releasedPartialMargin || 0) -
    position.initialMargin - Number(position.entryFee || 0) +
    Number(position.realizedPartialPnl || 0) - Number(position.fundingPaidFromWallet || 0);
  state.freeBalance += released;
  const trade = state.trades.find((t) => t.id === position.tradeId);
  if (trade) {
    trade.status = "CLOSED";
    trade.exitPrice = round(exitPrice, 8);
    trade.exitReason = reason;
    trade.grossPnl = round(grossPnl, 6);
    trade.exitFee = round(exitFee, 6);
    trade.netPnl = round(netPnl, 6);
    trade.closedAt = new Date(now).toISOString();
    trade.fundingPaid = round(position.fundingPaid, 6);
    if (reason === "LIQUIDATION") trade.liquidationMarkPrice = round(position.markPrice, 8);
  }
  state.positions = state.positions.filter((p) => p.id !== position.id);
  record(state, reason === "LIQUIDATION" ? "LIQUIDATION" : "EXIT",
    position.symbol + " " + position.side + " paper " + reason,
    { symbol: position.symbol, side: position.side, exitPrice: round(exitPrice, 8), netPnl: round(netPnl, 6) });
}

export function openFuturesPaperPosition(stateInput, market, signal, now = Date.now()) {
  const state = structuredClone(stateInput);
  const side = signal?.decision;
  const plan = signal?.tradePlan;
  if (state.mode !== "PAPER_ONLY" || state.marginMode !== "ISOLATED" ||
      !["LONG", "SHORT"].includes(side) || !plan ||
      typeof market?.symbol !== "string" || signal?.symbol !== market.symbol ||
      !validMarket(market, now, state.settings.maxDataAgeMs)) return state;
  if (market.maintenanceMarginBrackets != null &&
      !normalizeMaintenanceMarginBrackets(market.maintenanceMarginBrackets).length) return state;
  if (state.positions.some((p) => p.symbol === market.symbol) ||
      state.positions.length >= state.settings.maxOpenPositions) return state;
  const entryReference = side === "LONG" ? market.book.bestAsk : market.book.bestBid;
  const entryPrice = entryReference * (side === "LONG"
    ? 1 + state.settings.slippageRate : 1 - state.settings.slippageRate);
  const stop = Number(plan.stop);
  const target1 = Number(plan.target1);
  const target2 = Number(plan.target2);
  const validLevels = side === "LONG"
    ? stop > 0 && stop < entryPrice && target1 > entryPrice && target2 > target1
    : stop > entryPrice && target1 < entryPrice && target2 < target1;
  if (!validLevels) return state;
  const leverage = state.settings.leverage;
  const riskBudget = getFuturesPaperMetrics(state).equity * state.settings.riskPerTrade;
  const stopDistance = Math.abs(entryPrice - stop);
  const feePerUnit = entryPrice * state.settings.feeRate + stop * state.settings.feeRate;
  const riskPerUnit = stopDistance + feePerUnit;
  const riskQty = riskPerUnit > 0 ? riskBudget / riskPerUnit : 0;
  const marginQty = state.freeBalance * leverage / entryPrice;
  const quantity = normalizeQuantity(Math.min(riskQty, marginQty), entryPrice, market.exchangeFilters);
  if (!quantity) return state;
  const positionNotional = quantity * entryPrice;
  const initialMargin = positionNotional / leverage;
  const entryFee = positionNotional * state.settings.feeRate;
  if (initialMargin + entryFee > state.freeBalance) return state;
  const reward = Math.abs(target2 - entryPrice) - entryPrice * state.settings.feeRate - target2 * state.settings.feeRate;
  const netRR = reward / riskPerUnit;
  if (!Number.isFinite(netRR) || netRR < state.settings.minNetRewardRisk) return state;
  const tradeId = id();
  const maintenanceMarginBrackets = normalizeMaintenanceMarginBrackets(market.maintenanceMarginBrackets);
  const entryBracket = selectMaintenanceMarginBracket(maintenanceMarginBrackets, quantity * Number(market.markPrice));
  const position = {
    id: tradeId, tradeId, symbol: market.symbol, side,
    leverage, marginMode: "ISOLATED",
    entryPrice, markPrice: Number(market.markPrice),
    initialQty: quantity, remainingQty: quantity,
    initialMargin, isolatedWallet: initialMargin,
    entryFee, fundingPaid: 0, fundingPaidFromWallet: 0, realizedPartialPnl: 0,
    releasedPartialMargin: 0,
    stop, target1, target2, target1Done: false,
    openedAt: new Date(now).toISOString(),
    liquidationPrice: null,
    