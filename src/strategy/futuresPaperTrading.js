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

function validMarkPrice(market, now, maxAgeMs) {
  const markObservedAt = Number(market?.markPriceObservedAt);
  return finitePositive(market?.markPrice) &&
    Number.isSafeInteger(markObservedAt) && now >= markObservedAt &&
    now - markObservedAt <= maxAgeMs;
}

function validMarket(market, now, maxAgeMs) {
  const book = market?.book;
  return validMarkPrice(market, now, maxAgeMs) &&
    book && finitePositive(book.bestBid) && finitePositive(book.bestAsk) &&
    book.bestAsk > book.bestBid &&
    Number.isSafeInteger(book.observedAt) && now >= book.observedAt &&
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
  if (!filters || !finiteNonNegative(filters.minPrice) ||
      !finiteNonNegative(filters.maxPrice) || !finiteNonNegative(filters.tickSize) ||
      (Number(filters.minPrice) > 0 && Number(price) < Number(filters.minPrice)) ||
      (Number(filters.maxPrice) > 0 && Number(price) > Number(filters.maxPrice)) ||
      // This simulator models market taker fills: PRICE_FILTER tickSize=0
      // disables tick validation and a positive tick is not a market-price rounding rule.
      !finitePositive(filters.stepSize) ||
      !finitePositive(filters.minQty) || !finitePositive(filters.maxQty) ||
      !finitePositive(filters.minNotional) ||
      (filters.maxNotional != null && !finitePositive(filters.maxNotional)) ||
      !Number.isFinite(raw) || raw <= 0 || !finitePositive(price)) return null;
  const step = Number(filters.stepSize);
  const minQty = Number(filters.minQty);
  if (raw < minQty) return null;
  // Binance LOT_SIZE is anchored at minQty: (quantity - minQty) % stepSize = 0.
  const qty = minQty + Math.floor((raw - minQty + step * 1e-10) / step) * step;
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
  // Persisted/browser-restored state is untrusted input: enforce the hard cap
  // at the order-entry boundary, not only during snapshot processing.
  state.settings.maxLeverage = 5;
  state.settings.leverage = Math.min(5, Math.max(1, Number(state.settings.leverage) || 5));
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
    liquidationEstimateType: maintenanceMarginBrackets.length ? "CONTRACT_BRACKET_ESTIMATE" : "FIXED_MMR_APPROXIMATION",
    maintenanceMarginBrackets: maintenanceMarginBrackets.length ? maintenanceMarginBrackets : null,
    maintenanceMarginRateUsed: entryBracket?.maintMarginRatio ?? state.settings.maintenanceMarginRate,
    lastFundingTime: Number(market.fundingTime || 0),
    lastProcessedCandleCloseTime: Number(market.lastClosedCandle?.closeTime || 0)
  };
  position.liquidationPrice = estimateFuturesLiquidationPrice(position, state.settings.maintenanceMarginRate, maintenanceMarginBrackets);
  if (maintenanceMarginBrackets.length && (!entryBracket || !finitePositive(position.liquidationPrice))) return state;
  state.freeBalance -= initialMargin + entryFee;
  state.positions.push(position);
  state.trades.unshift({
    id: tradeId, symbol: market.symbol, side, status: "OPEN",
    leverage, marginMode: "ISOLATED", entryPrice: round(entryPrice, 8),
    quantity: round(quantity, 10), notional: round(positionNotional, 4),
    initialMargin: round(initialMargin, 4), entryFee: round(entryFee, 6),
    riskBudget: round(riskBudget, 4), stop: round(stop, 8),
    target1: round(target1, 8), target2: round(target2, 8),
    liquidationPrice: position.liquidationPrice,
    liquidationEstimateType: position.liquidationEstimateType,
    maintenanceMarginRateUsed: position.maintenanceMarginRateUsed,
    netRewardRisk: round(netRR, 3),
    openedAt: position.openedAt
  });
  record(state, "ENTRY", market.symbol + " " + side + " " + leverage + "x isolated paper position opened",
    { symbol: market.symbol, side, leverage, quantity: round(quantity, 10), entryPrice: round(entryPrice, 8), liquidationPrice: position.liquidationPrice });
  return state;
}


export function closeFuturesPaperPosition(stateInput, positionId, exitPrice, reason = "MANUAL", now = Date.now()) {
  if (!finitePositive(exitPrice)) return structuredClone(stateInput);
  const state = structuredClone(stateInput);
  const position = state.positions.find((item) => item.id === positionId);
  if (!position) return state;
  closePosition(state, position, Number(exitPrice), reason, now);
  return state;
}

export function closeFuturesPaperPositionFromMarket(stateInput, positionId, market, now = Date.now()) {
  const position = stateInput.positions.find((item) => item.id === positionId);
  if (!position || market?.symbol !== position.symbol ||
      !validMarket(market, now, stateInput.settings.maxDataAgeMs)) {
    return structuredClone(stateInput);
  }
  return closeFuturesPaperPosition(stateInput, positionId, Number(market.markPrice), "MANUAL", now);
}

export function processFuturesPaperSnapshot(previous, markets, signals, now = Date.now()) {
  const state = structuredClone(previous);
  state.settings.leverage = Math.min(5, Math.max(1, Number(state.settings.leverage) || 5));
  const today = dayKey(now);
  if (state.day !== today) {
    state.day = today;
    state.dayStartEquity = getFuturesPaperMetrics(state).equity;
  }
  const marketBySymbol = Object.fromEntries(markets.map((m) => [m.symbol, m]));
  for (const position of [...state.positions]) {
    const market = marketBySymbol[position.symbol];
    // Liquidation and funding are driven by Mark Price, not the order book.
    // A stale/missing depth snapshot must never suppress a fresh Mark Price
    // maintenance-margin check for an already-open isolated position.
    if (!market || !validMarkPrice(market, now, state.settings.maxDataAgeMs)) continue;
    if (market.maintenanceMarginBrackets != null &&
        !normalizeMaintenanceMarginBrackets(market.maintenanceMarginBrackets).length) continue;
    const currentTiers = normalizeMaintenanceMarginBrackets(market.maintenanceMarginBrackets || position.maintenanceMarginBrackets);
    if (currentTiers.length &&
        !selectMaintenanceMarginBracket(currentTiers, Number(market.markPrice) * position.remainingQty)) continue;
    position.markPrice = Number(market.markPrice);
    const fundingRows = Array.isArray(market.fundingHistory)
      ? market.fundingHistory
      : [{
          fundingTime: market.fundingTime,
          fundingRate: market.fundingRate,
          // A current mark snapshot is not proof of the historical settlement
          // mark. Require an explicitly supplied settlement-specific value.
          markPrice: market.settlementMarkPrice
        }];
    const settlements = fundingRows
      .filter((row) => finiteNumericValue(row?.fundingTime) &&
        Number.isSafeInteger(Number(row.fundingTime)) && Number(row.fundingTime) > 0 &&
        Number(row.fundingTime) > Number(position.lastFundingTime || 0) &&
        Number(row.fundingTime) <= now && finiteNumericValue(row?.fundingRate))
      .sort((a, b) => Number(a.fundingTime) - Number(b.fundingTime));
    for (const settlement of settlements) {
      const fundingTime = Number(settlement.fundingTime);
      // Historical funding is charged against the settlement's associated mark
      // price. Never substitute the current mark: that would rewrite past cashflows.
      if (!finitePositive(settlement.markPrice)) break;
      const fundingMark = Number(settlement.markPrice);
      const settlementTiers = normalizeMaintenanceMarginBrackets(market.maintenanceMarginBrackets || position.maintenanceMarginBrackets);
      const settlementBracket = selectMaintenanceMarginBracket(settlementTiers, fundingMark * position.remainingQty);
      if (settlementTiers.length && !settlementBracket) break;
      const payment = fundingMark * position.remainingQty * Number(settlement.fundingRate) *
        (position.side === "LONG" ? 1 : -1);
      // Apply every missed settlement in timestamp order. Wallet debits are consumed
      // first; only the unpaid remainder reduces isolated collateral.
      let walletDelta = 0;
      let isolatedMarginDelta = 0;
      if (payment > 0) {
        const walletPayment = Math.min(state.freeBalance, payment);
        state.freeBalance -= walletPayment;
        position.fundingPaidFromWallet += walletPayment;
        walletDelta = -walletPayment;
        isolatedMarginDelta = -(payment - walletPayment);
        position.isolatedWallet += isolatedMarginDelta;
      } else if (payment < 0) {
        state.freeBalance += -payment;
        position.fundingPaidFromWallet += payment;
        walletDelta = -payment;
      }
      position.fundingPaid += payment;
      position.lastFundingTime = fundingTime;
      record(state, "FUNDING", position.symbol + " funding settlement", {
        symbol: position.symbol,
        fundingTime,
        markPrice: fundingMark,
        amount: round(payment, 6),
        walletDelta: round(walletDelta, 6),
        isolatedMarginDelta: round(isolatedMarginDelta, 6)
      });

      // A funding debit can exhaust isolated collateral. Evaluate maintenance
      // immediately at the settlement's associated mark price before applying
      // any later missed settlement to a position that should already be closed.
      const settlementUnrealized = (fundingMark - position.entryPrice) *
        (position.side === "LONG" ? 1 : -1) * position.remainingQty;
      const settlementMaintenance = settlementBracket
        ? calculateMaintenanceMargin(fundingMark * position.remainingQty, settlementBracket)
        : fundingMark * position.remainingQty * state.settings.maintenanceMarginRate;
      const settlementLiquidationFee = fundingMark * position.remainingQty * state.settings.liquidationFeeRate;
      if (position.isolatedWallet + settlementUnrealized <= settlementMaintenance + settlementLiquidationFee) {
        position.markPrice = fundingMark;
        closePosition(state, position, fundingMark, "LIQUIDATION", fundingTime);
        break;
      }
    }
    if (!state.positions.some((item) => item.id === position.id)) continue;
    const unrealized = (position.markPrice - position.entryPrice) *
      (position.side === "LONG" ? 1 : -1) * position.remainingQty;
    const activeTiers = normalizeMaintenanceMarginBrackets(market.maintenanceMarginBrackets || position.maintenanceMarginBrackets);
    const activeBracket = selectMaintenanceMarginBracket(activeTiers, position.markPrice * position.remainingQty);
    if (activeTiers.length && !activeBracket) continue;
    const maintenance = activeBracket
      ? calculateMaintenanceMargin(position.markPrice * position.remainingQty, activeBracket)
      : position.markPrice * position.remainingQty * state.settings.maintenanceMarginRate;
    if (activeBracket) position.maintenanceMarginRateUsed = activeBracket.maintMarginRatio;
    const liquidationFee = position.markPrice * position.remainingQty * state.settings.liquidationFeeRate;
    if (position.isolatedWallet + unrealized <= maintenance + liquidationFee) {
      closePosition(state, position, position.markPrice, "LIQUIDATION", now);
      continue;
    }
    const candle = market.lastClosedCandle;
    if (validClosedCandle(candle, now, position.lastProcessedCandleCloseTime)) {
      position.lastProcessedCandleCloseTime = Number(candle.closeTime);
      const long = position.side === "LONG";
      const stopHit = long ? candle.low <= position.stop : candle.high >= position.stop;
      const tp1Hit = !position.target1Done && (long ? candle.high >= position.target1 : candle.low <= position.target1);
      const tp2Hit = long ? candle.high >= position.target2 : candle.low <= position.target2;
      if (stopHit) closePosition(state, position, position.stop, "STOP_LOSS", now);
      else if (tp2Hit) closePosition(state, position, position.target2, "TAKE_PROFIT_2", now);
      else if (tp1Hit) {
        const qty = position.remainingQty * 0.5;
        const exit = position.side === "LONG" ? position.target1 * (1 - state.settings.slippageRate) : position.target1 * (1 + state.settings.slippageRate);
        const pnl = (exit - position.entryPrice) * (long ? 1 : -1) * qty;
        const fee = exit * qty * state.settings.feeRate;
        // Release the proportional share of current isolated collateral, not
        // original margin: funding debits may already have reduced this wallet.
        const releasedMargin = position.isolatedWallet * (qty / position.remainingQty);
        state.freeBalance += Math.max(0, releasedMargin + pnl - fee);
        position.isolatedWallet -= releasedMargin;
        // Keep initialMargin immutable as the original trade-level capital basis.
        // Track returned collateral separately so final trade PnL reconciles
        // across partial and final exits.
        position.releasedPartialMargin = Number(position.releasedPartialMargin || 0) + releasedMargin;
        position.realizedPartialPnl = Number(position.realizedPartialPnl || 0) + pnl - fee;
        position.remainingQty -= qty;
        position.target1Done = true;
        position.stop = position.entryPrice;
        const trade = state.trades.find((t) => t.id === position.tradeId);
        if (trade) trade.partialExit = { price: round(exit, 8), quantity: round(qty, 10), pnl: round(pnl - fee, 6) };
        record(state, "PARTIAL_EXIT", position.symbol + " TP1; stop moved to entry", { symbol: position.symbol });
      }
    }
    position.liquidationPrice = estimateFuturesLiquidationPrice(position, state.settings.maintenanceMarginRate, activeTiers);
  }
  if (state.enabled && state.positions.length < state.settings.maxOpenPositions) {
    const loss = state.dayStartEquity - getFuturesPaperMetrics(state).equity;
    if (loss < state.dayStartEquity * state.settings.dailyLossLimit) {
      state.lastSignalCandleBySymbol ||= {};
      for (const signal of signals.filter((s) => ["LONG", "SHORT"].includes(s.decision) && s.tradePlan)) {
        const market = marketBySymbol[signal.symbol];
        const candleTime = Number(signal.signalCandleCloseTime || market?.lastClosedCandle?.closeTime || now);
        if (!market || !candleTime || candleTime <= Number(state.lastSignalCandleBySymbol[signal.symbol] || 0)) continue;
        state.lastSignalCandleBySymbol[signal.symbol] = candleTime;
        const next = openFuturesPaperPosition(state, market, signal, now);
        if (next.positions.length > state.positions.length) {
          Object.assign(state, next);
          break;
        }
      }
    }
  }
  return state;
}
