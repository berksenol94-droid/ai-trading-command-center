import { normalizeSpotQuantity } from "./spotFilters.js";
export const PAPER_DEFAULTS = Object.freeze({
  startingBalance: 100,
  riskPerTrade: 0.005,
  dailyLossLimit: 0.015,
  maxLeverage: 1,
  allowShort: false,
  feeRate: 0.0004,
  slippageRate: 0.0002,
  maxDataAgeMs: 10 * 60 * 1000,
  maxOpenPositions: 2,
  minNetRewardRisk: 2
});

const round = (value, digits = 8) => Number(Number(value).toFixed(digits));
const dayKey = (date) => new Date(date).toISOString().slice(0, 10);

export function createPaperState(overrides = {}) {
  const settings = { ...PAPER_DEFAULTS, ...overrides };
  return {
    version: 1,
    mode: "PAPER_ONLY",
    enabled: false,
    settings,
    initialBalance: settings.startingBalance,
    balance: settings.startingBalance,
    dayStartEquity: settings.startingBalance,
    day: dayKey(Date.now()),
    peakEquity: settings.startingBalance,
    positions: [],
    trades: [],
    events: [],
    lastProcessed: {},
    lastExitBySymbol: {},
    dailyLockRecorded: false,
    createdAt: new Date().toISOString()
  };
}

export function getPaperMetrics(state, prices = {}) {
  const positionValues = state.positions.reduce((totals, position) => {
    const price = Number(prices[position.symbol] ?? position.lastPrice ?? position.entry);
    const direction = position.side === "LONG" ? 1 : -1;
    const marketValue = position.side === "LONG" ? price * position.remainingQty : (price - position.entry) * direction * position.remainingQty;
    const grossPnl = (price - position.entry) * direction * position.remainingQty;
    const exitFee = Math.abs(price * position.remainingQty) * state.settings.feeRate;
    totals.marketValue += marketValue;
    totals.unrealizedPnl += grossPnl - exitFee;
    return totals;
  }, { marketValue: 0, unrealizedPnl: 0 });
  const equity = state.balance + positionValues.marketValue - state.positions.reduce((sum, position) => {
    const price = Number(prices[position.symbol] ?? position.lastPrice ?? position.entry);
    return sum + Math.abs(price * position.remainingQty) * state.settings.feeRate;
  }, 0);
  const peak = Math.max(state.peakEquity || state.initialBalance, equity);
  return {
    balance: round(state.balance, 4),
    equity: round(equity, 4),
    unrealizedPnl: round(positionValues.unrealizedPnl, 4),
    realizedPnl: round(state.trades.filter((trade) => trade.status === "CLOSED").reduce((sum, trade) => sum + Number(trade.netPnl || 0), 0), 4),
    returnPct: round(((equity / state.initialBalance) - 1) * 100, 3),
    drawdownPct: round(peak > 0 ? ((peak - equity) / peak) * 100 : 0, 3),
    winRate: state.trades.length
      ? round((state.trades.filter((trade) => trade.status === "CLOSED" && trade.netPnl > 0).length /
        state.trades.filter((trade) => trade.status === "CLOSED").length || 0) * 100, 1)
      : 0,
    closedTrades: state.trades.filter((trade) => trade.status === "CLOSED").length,
    openPositions: state.positions.length
  };
}

function recordEvent(state, type, message, details = {}) {
  state.events.unshift({ id: cryptoId(), at: new Date().toISOString(), type, message, ...details });
  state.events = state.events.slice(0, 100);
}
function cryptoId() {
  return globalThis.crypto?.randomUUID?.() || "paper-" + Date.now() + "-" + Math.random().toString(36).slice(2, 9);
}
function getPrice(market, now = Date.now(), maxAgeMs = PAPER_DEFAULTS.maxDataAgeMs) {
  const book = market?.binanceBook;
  if (!book || !Number.isFinite(book.bestBid) || !Number.isFinite(book.bestAsk)
    || !(book.bestBid > 0) || !(book.bestAsk > book.bestBid)
    || !Number.isFinite(book.observedAt) || now - book.observedAt < 0 || now - book.observedAt > maxAgeMs) return null;
  return Number(book.bestAsk);
}
function getLastCandle(market) {
  const candles = market?.candles || [];
  return candles.length ? candles[candles.length - 1] : null;
}
function exitPosition(state, position, price, reason, candleTime) {
  const qty = position.remainingQty;
  if (!(qty > 0)) return;
  const adversePrice = position.side === "LONG"
    ? price * (1 - state.settings.slippageRate)
    : price * (1 + state.settings.slippageRate);
  const gross = (adversePrice - position.entry) * (position.side === "LONG" ? 1 : -1) * qty;
  const fee = Math.abs(adversePrice * qty) * state.settings.feeRate;
  const net = gross - fee;
  state.balance += position.side === "LONG" ? adversePrice * qty - fee : net;
  position.netPnl += net;
  position.remainingQty = 0;
  position.lastPrice = price;
  const trade = state.trades.find((item) => item.id === position.tradeId);
  if (trade) {
    trade.netPnl = round(position.netPnl, 6);
    trade.exitPrice = round(adversePrice, 8);
    trade.exitReason = reason;
    trade.closedAt = new Date().toISOString();
    trade.status = "CLOSED";
    trade.durationMs = Date.now() - new Date(trade.openedAt).getTime();
  }
  state.positions = state.positions.filter((item) => item.id !== position.id);
  state.lastExitBySymbol = { ...(state.lastExitBySymbol || {}), [position.symbol]: candleTime };
  recordEvent(state, "EXIT", position.symbol + " " + reason, { symbol: position.symbol, price: round(adversePrice, 8), netPnl: round(net, 6), candleTime });
  recordEvent(state, "RESCAN", position.symbol + " işlemi tamamlandı; yeni Spot LONG giriş bölgesi aranıyor.", { symbol: position.symbol, previousSide: position.side, exitReason: reason, referencePrice: round(adversePrice, 8), candleTime });
}

function updateOpenPosition(state, position, market) {
  // Process every unseen closed candle in chronological order. Looking only at the
  // latest candle can skip stop/target events when refreshes are delayed.
  const candles = (market?.candles || [])
    .filter((candle) => Number.isFinite(candle?.closeTime) && candle.closeTime > position.lastCandleTime)
    .sort((a, b) => a.closeTime - b.closeTime);
  for (const candle of candles) {
    if (!state.positions.some((item) => item.id === position.id)) return;
    if (![candle.open, candle.high, candle.low, candle.close].every(Number.isFinite)
      || candle.low > candle.high || candle.close <= 0) continue;
    position.lastCandleTime = candle.closeTime;
    position.lastPrice = candle.close;
    const long = position.side === "LONG";
    const stopHit = long ? candle.low <= position.stop : candle.high >= position.stop;
    const target1Hit = !position.target1Done && (long ? candle.high >= position.target1 : candle.low <= position.target1);
    const target2Hit = long ? candle.high >= position.target2 : candle.low <= position.target2;
    // Conservative candle rule: if stop and any target are touched in one candle, assume stop first.
    if (stopHit) {
      exitPosition(state, position, position.stop, position.target1Done ? "BREAKEVEN_OR_TRAILING_STOP" : "STOP_LOSS", candle.closeTime);
      return;
    }
    if (target2Hit) {
      if (target1Hit && !position.target1Done) {
        const partialQty = Math.min(position.remainingQty, position.initialQty * 0.5);
        exitPartial(state, position, partialQty, position.target1, "TAKE_PROFIT_1");
      }
      exitPosition(state, position, position.target2, "TAKE_PROFIT_2", candle.closeTime);
      return;
    }
    if (target1Hit && !position.target1Done) {
      const partialQty = Math.min(position.remainingQty, position.initialQty * 0.5);
      exitPartial(state, position, partialQty, position.target1, "TAKE_PROFIT_1");
      position.target1Done = true;
      position.stop = position.entry;
      recordEvent(state, "PROTECT", position.symbol + " TP1 alındı; stop giriş seviyesine taşındı.", { symbol: position.symbol });
    }
  }
}
function exitPartial(state, position, qty, price, reason) {
  const fill = position.side === "LONG"
    ? price * (1 - state.settings.slippageRate)
    : price * (1 + state.settings.slippageRate);
  const gross = (fill - position.entry) * (position.side === "LONG" ? 1 : -1) * qty;
  const fee = Math.abs(fill * qty) * state.settings.feeRate;
  const net = gross - fee;
  state.balance += position.side === "LONG" ? fill * qty - fee : net;
  position.netPnl += net;
  position.remainingQty = round(position.remainingQty - qty, 10);
  position.target1Done = true;
  const trade = state.trades.find((item) => item.id === position.tradeId);
  if (trade) {
    trade.netPnl = round(position.netPnl, 6);
    trade.partialExits = [...(trade.partialExits || []), { at: new Date().toISOString(), price: round(fill, 8), qty, netPnl: round(net, 6), reason }];
  }
  recordEvent(state, "PARTIAL_EXIT", position.symbol + " " + reason, { symbol: position.symbol, netPnl: round(net, 6) });
}

function openPosition(state, market, signal, now) {
  const plan = signal.tradePlan;
  const entryPrice = getPrice(market, now, state.settings.maxDataAgeMs);
  const side = signal.decision;
  if (side !== "LONG") return;
  const stopDistance = Math.abs(entryPrice - plan.stop);
  const isLong = side === "LONG";
  const validLevels = isLong
    ? plan.stop < entryPrice && plan.target1 > entryPrice && plan.target2 > plan.target1
    : plan.stop > entryPrice && plan.target1 < entryPrice && plan.target2 < plan.target1;
  if (!Number.isFinite(entryPrice) || entryPrice <= 0 || !Number.isFinite(stopDistance) || stopDistance <= 0 || !validLevels) return;

  const metrics = getPaperMetrics(state);
  const riskBudget = metrics.equity * state.settings.riskPerTrade;
  const entryFill = isLong
    ? entryPrice * (1 + state.settings.slippageRate)
    : entryPrice * (1 - state.settings.slippageRate);
  const stopFill = isLong
    ? plan.stop * (1 - state.settings.slippageRate)
    : plan.stop * (1 + state.settings.slippageRate);
  const targetFill = isLong
    ? plan.target2 * (1 - state.settings.slippageRate)
    : plan.target2 * (1 + state.settings.slippageRate);
  const entryFeePerUnit = Math.abs(entryFill) * state.settings.feeRate;
  const stopFeePerUnit = Math.abs(stopFill) * state.settings.feeRate;
  const targetFeePerUnit = Math.abs(targetFill) * state.settings.feeRate;
  // Size by the full estimated loss per unit, including adverse entry/stop fills and both fees.
  const estimatedRiskPerUnit = Math.abs(entryFill - stopFill) + entryFeePerUnit + stopFeePerUnit;
  const estimatedRewardPerUnit = Math.abs(targetFill - entryFill) - entryFeePerUnit - targetFeePerUnit;
  const netRewardRisk = estimatedRiskPerUnit > 0
    ? estimatedRewardPerUnit / estimatedRiskPerUnit
    : 0;
  const riskQty = estimatedRiskPerUnit > 0 ? riskBudget / estimatedRiskPerUnit : 0;

  const usedNotional = state.positions.reduce((sum, position) =>
    sum + position.remainingQty * Number(position.lastPrice || position.entry), 0);
  const availableNotional = Math.max(0, Math.min(metrics.equity * state.settings.maxLeverage - usedNotional, state.balance));
  const maxQtyByExposure = availableNotional / entryFill;
  const maxQtyByCash = state.balance / (entryFill * (1 + state.settings.feeRate));
  const rawQty = Math.min(riskQty, maxQtyByExposure, maxQtyByCash);
  const normalized = normalizeSpotQuantity(rawQty, entryFill, market.exchangeFilters);
  if (!normalized.valid) return;
  const qty = normalized.quantity;

  const notional = entryFill * qty;
  const entryFee = notional * state.settings.feeRate;
  if (notional > metrics.equity * state.settings.maxLeverage || entryFee >= state.balance
    || netRewardRisk < state.settings.minNetRewardRisk) return;
  const id = cryptoId();
  const trade = {
    id, symbol: market.symbol, side, status: "OPEN",
    openedAt: new Date(now).toISOString(),
    entryPrice: round(entryFill, 8), initialQty: round(qty, 10),
    notional: round(notional, 4), leverage: round(notional / metrics.equity, 3),
    stop: round(plan.stop, 8), target1: round(plan.target1, 8), target2: round(plan.target2, 8),
    riskBudget: round(riskBudget, 4), entryFee: round(entryFee, 6), netRewardRisk: round(netRewardRisk, 3),
    netPnl: round(-entryFee, 6), partialExits: [], strategyVersion: signal.strategyVersion,
    exchangeFilterSource: market.exchangeFilters.source || "BINANCE_SPOT_EXCHANGE_INFO",
    signalScore: Number.isFinite(signal.score) ? signal.score : null,
    signalReasons: Array.isArray(signal.reasons) ? signal.reasons.slice(0, 8) : []
  };
  state.balance -= notional + entryFee;
  state.positions.push({
    id, tradeId: id, symbol: market.symbol, side,
    entry: entryFill, initialQty: qty, remainingQty: qty,
    stop: plan.stop, target1: plan.target1, target2: plan.target2,
    target1Done: false, lastPrice: entryPrice,
    lastCandleTime: getLastCandle(market)?.closeTime ?? 0,
    netPnl: -entryFee, openedAt: trade.openedAt
  });
  state.trades.unshift(trade);
  recordEvent(state, "ENTRY", market.symbol + " " + side + " paper pozisyon açıldı.", { symbol: market.symbol, qty: round(qty, 10), entry: round(entryFill, 8), riskBudget: round(riskBudget, 4) });
}

export function processPaperSnapshot(previousState, markets, signals, now = Date.now()) {
  const state = structuredClone(previousState);
  state.settings.maxOpenPositions = Math.min(2, Math.max(1, Number(state.settings.maxOpenPositions) || 2));
  state.settings.maxLeverage = 1;
  state.settings.allowShort = false;
  const today = dayKey(now);
  if (state.day !== today) {
    state.day = today;
    state.dailyLockRecorded = false;
    state.dayStartEquity = getPaperMetrics(state).equity;
    recordEvent(state, "DAY_RESET", "Günlük risk limiti yeni gün için sıfırlandı.");
  }
  const marketBySymbol = Object.fromEntries(markets.map((market) => [market.symbol, market]));
  for (const position of [...state.positions]) {
    const market = marketBySymbol[position.symbol];
    if (market) {
      const candle = getLastCandle(market);
      updateOpenPosition(state, position, market);
      if (candle && !state.positions.some((item) => item.id === position.id)) {
        state.lastProcessed[position.symbol] = candle.closeTime;
      }
    }
  }

  if (state.enabled) {
    const metrics = getPaperMetrics(state);
    const dailyLoss = state.dayStartEquity - metrics.equity;
    const dailyLocked = dailyLoss >= state.dayStartEquity * state.settings.dailyLossLimit;
    if (!dailyLocked && state.positions.length < state.settings.maxOpenPositions) {
      // Rank fresh candidates before allocating the two available slots.
      const candidates = signals
        .filter((signal) => signal.decision === "LONG" && signal.tradePlan)
        .filter((signal) => !state.positions.some((position) => position.symbol === signal.symbol))
        .map((signal) => {
          const market = marketBySymbol[signal.symbol];
          const candle = getLastCandle(market);
          const entry = getPrice(market);
          const plan = signal.tradePlan || {};
          const stopDistance = Math.abs(entry - Number(plan.stop));
          const rewardDistance = Math.abs(Number(plan.target2) - entry);
          return { signal, market, candle, netRR: stopDistance > 0 ? rewardDistance / stopDistance : 0, score: Math.abs(Number(signal.score) || 0) };
        })
        .filter(({ market, candle }) => market && candle &&
          Number.isFinite(candle.closeTime) &&
          now - candle.closeTime <= state.settings.maxDataAgeMs &&
          candle.closeTime <= now &&
          state.lastProcessed[market.symbol] !== candle.closeTime &&
          (state.lastExitBySymbol?.[market.symbol] ?? -1) < candle.closeTime)
        .sort((a, b) => b.score - a.score || b.netRR - a.netRR || a.signal.symbol.localeCompare(b.signal.symbol));

      for (const candidate of candidates) {
        if (state.positions.length >= state.settings.maxOpenPositions) break;
        const { signal, market, candle } = candidate;
        state.lastProcessed[signal.symbol] = candle.closeTime;
        openPosition(state, market, signal, now);
      }
    } else if (dailyLocked && !state.dailyLockRecorded) {
      state.dailyLockRecorded = true;
      recordEvent(state, "RISK_LOCK", "Günlük kayıp limiti doldu; yeni paper işlemler durduruldu.");
    }
  }
  state.peakEquity = Math.max(state.peakEquity, getPaperMetrics(state).equity);
  state.updatedAt = new Date(now).toISOString();
  return state;
}

export function closePaperPosition(previousState, symbol, price, reason = "MANUAL_CLOSE") {
  const state = structuredClone(previousState);
  const position = state.positions.find((item) => item.symbol === symbol);
  if (!position || !Number.isFinite(price) || price <= 0) return state;
  exitPosition(state, position, price, reason, Date.now());
  return state;
}
