import { estimateIsolatedLiquidationPrice } from "./futuresRisk.js";

export const FUTURES_PAPER_DEFAULTS = Object.freeze({
  startingBalance: 100,
  riskPerTrade: 0.005,
  dailyLossLimit: 0.015,
  leverage: 5,
  maxLeverage: 5,
  allowShort: true,
  feeRate: 0.0004,
  spreadRate: 0.0002,
  slippageRate: 0.0002,
  maintenanceMarginRate: 0.005,
  liquidationFeeRate: 0.005,
  maxDataAgeMs: 10 * 60 * 1000,
  maxOpenPositions: 2,
  minNetRewardRisk: 2
});

const round = (value, digits = 8) => Number(Number(value).toFixed(digits));
const dayKey = (timestamp) => new Date(timestamp).toISOString().slice(0, 10);
const finite = (value) => typeof value === "number" && Number.isFinite(value);

function makeId() {
  return globalThis.crypto?.randomUUID?.() ||
    "futures-paper-" + Date.now() + "-" + Math.random().toString(36).slice(2, 10);
}

function record(state, type, message, details = {}) {
  state.events.unshift({ id: makeId(), at: new Date().toISOString(), type, message, ...details });
  state.events = state.events.slice(0, 200);
}

export function createFuturesPaperState(overrides = {}) {
  const settings = { ...FUTURES_PAPER_DEFAULTS, ...overrides };
  return {
    version: 1,
    mode: "PAPER_ONLY",
    marketType: "FUTURES",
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
    dailyLockRecorded: false,
    createdAt: new Date().toISOString()
  };
}

export function getFuturesPaperMetrics(state, prices = {}) {
  const open = state.positions.reduce((totals, position) => {
    const mark = Number(prices[position.symbol] ?? position.lastMarkPrice ?? position.entry);
    const direction = position.side === "LONG" ? 1 : -1;
    const exitCostRate = state.settings.slippageRate + state.settings.spreadRate / 2;
    const estimatedExit = position.side === "LONG"
      ? mark * (1 - exitCostRate)
      : mark * (1 + exitCostRate);
    const gross = (estimatedExit - position.entry) * direction * position.remainingQty;
    const exitFee = Math.abs(estimatedExit * position.remainingQty) * state.settings.feeRate;
    totals.margin += position.margin;
    totals.unrealized += gross - exitFee;
    totals.grossUnrealized += gross;
    return totals;
  }, { margin: 0, unrealized: 0, grossUnrealized: 0 });
  const equity = state.balance + open.margin + open.unrealized;
  const peak = Math.max(state.peakEquity || state.initialBalance, equity);
  const closed = state.trades.filter((trade) => trade.status === "CLOSED");
  const wins = closed.filter((trade) => trade.netPnl > 0).length;
  return {
    balance: round(state.balance, 4),
    isolatedMargin: round(open.margin, 4),
    equity: round(equity, 4),
    unrealizedPnl: round(open.unrealized, 4),
    realizedPnl: round(closed.reduce((sum, trade) => sum + Number(trade.netPnl || 0), 0), 4),
    returnPct: round((equity / state.initialBalance - 1) * 100, 3),
    drawdownPct: round(peak > 0 ? (peak - equity) / peak * 100 : 0, 3),
    winRatePct: closed.length ? round(wins / closed.length * 100, 2) : 0,
    closedTrades: closed.length,
    openPositions: state.positions.length
  };
}

function currentMark(market, now, maxAgeMs) {
  const price = Number(market?.markPrice ?? market?.price);
  const observedAt = Number(market?.markObservedAt ?? market?.observedAt ?? Date.parse(market?.fetchedAt || ""));
  if (!finite(price) || price <= 0 || !finite(observedAt) ||
      now - observedAt < 0 || now - observedAt > maxAgeMs) return null;
  return price;
}

function applyExit(state, position, quantity, rawPrice, reason, candleTime) {
  if (!(quantity > 0) || quantity > position.remainingQty + 1e-10) return;
  const direction = position.side === "LONG" ? 1 : -1;
  const executionCostRate = state.settings.slippageRate + state.settings.spreadRate / 2;
  const adverse = position.side === "LONG"
    ? rawPrice * (1 - executionCostRate)
    : rawPrice * (1 + executionCostRate);
  const feeRate = state.settings.feeRate + (reason === "LIQUIDATION" ? state.settings.liquidationFeeRate : 0);
  const fee = Math.abs(adverse * quantity) * feeRate;
  const gross = (adverse - position.entry) * direction * quantity;
  let net = gross - fee;
  const marginRelease = position.margin * (quantity / position.remainingQty);
  if (reason === "LIQUIDATION") net = Math.max(net, -position.margin - position.netPnl);
  state.balance += marginRelease + net;
  position.margin = Math.max(0, position.margin - marginRelease);
  position.netPnl += net;
  position.remainingQty = Math.max(0, position.remainingQty - quantity);
  position.lastMarkPrice = rawPrice;
  const trade = state.trades.find((item) => item.id === position.tradeId);
  if (trade) {
    trade.netPnl = round(position.netPnl, 6);
    trade.fundingPaid = round(position.fundingPaid || 0, 8);
    trade.exitPrice = round(adverse, 8);
    trade.exitReason = reason;
    trade.status = position.remainingQty <= 1e-10 ? "CLOSED" : "OPEN";
    trade.marginReturned = round((trade.marginReturned || 0) + marginRelease, 8);
    trade.partialExits = Array.isArray(trade.partialExits) ? trade.partialExits : [];
    trade.partialExits.push({
      at: new Date(candleTime).toISOString(),
      reason,
      quantity: round(quantity, 10),
      executionPrice: round(adverse, 8),
      grossPnl: round(gross, 8),
      fee: round(fee, 8),
      netPnl: round(net, 8),
      marginReturned: round(marginRelease, 8)
    });
    if (trade.status === "CLOSED") trade.closedAt = new Date(candleTime).toISOString();
  }
  if (position.remainingQty <= 1e-10) {
    state.positions = state.positions.filter((item) => item.id !== position.id);
    record(state, "EXIT", position.symbol + " " + reason, {
      symbol: position.symbol, side: position.side,
      price: round(adverse, 8), netPnl: round(net, 6), candleTime
    });
  }
}

function refreshPositionLiquidationPrice(state, position) {
  const notional = position.entry * position.remainingQty;
  const rate = state.settings.maintenanceMarginRate + state.settings.liquidationFeeRate;
  const denominator = position.remainingQty * (position.side === "LONG" ? 1 - rate : 1 + rate);
  const numerator = position.side === "LONG"
    ? notional - position.margin
    : notional + position.margin;
  const price = denominator > 0 ? numerator / denominator : NaN;
  position.liquidationPrice = finite(price) && price > 0
    ? round(price, 8)
    : position.side === "LONG" ? 0 : null;
}

function applyFunding(state, position, market, now) {
  const events = Array.isArray(market?.funding) ? market.funding : [];
  for (const item of events) {
    const fundingTime = Number(item?.fundingTime);
    const fundingRate = Number(item?.fundingRate);
    const markPrice = Number(item?.markPrice);
    if (!finite(fundingTime) || !finite(fundingRate) || !finite(markPrice) ||
        fundingTime <= position.lastFundingTime || fundingTime > now || markPrice <= 0) continue;
    const direction = position.side === "LONG" ? 1 : -1;
    const payment = direction * fundingRate * markPrice * position.remainingQty;
    // Binance first settles funding against the Futures wallet's available
    // balance; only an insufficient wallet balance causes the shortfall to
    // reduce the isolated position margin. Funding receipts increase wallet balance.
    let walletDebit = 0;
    let marginDebit = 0;
    if (payment > 0) {
      walletDebit = Math.min(state.balance, payment);
      state.balance -= walletDebit;
      marginDebit = payment - walletDebit;
      if (marginDebit > 0) {
        position.margin = Math.max(0, position.margin - marginDebit);
        refreshPositionLiquidationPrice(state, position);
      }
    } else {
      state.balance -= payment;
    }
    position.netPnl -= payment;
    position.fundingPaid += payment;
    position.lastFundingTime = fundingTime;
    const trade = state.trades.find((item) => item.id === position.tradeId);
    if (trade) trade.fundingPaid = round((trade.fundingPaid || 0) + payment, 8);
    record(state, "FUNDING", position.symbol + " funding settlement", {
      symbol: position.symbol, side: position.side,
      fundingRate, payment: round(payment, 8),
      walletDebit: round(walletDebit, 8),
      marginDebit: round(marginDebit, 8),
      marginAfter: round(position.margin, 8), fundingTime
    });

    // Funding can reduce isolated collateral below maintenance margin even
    // when no new mark candle has arrived. Recheck at the settlement mark
    // immediately instead of waiting for the next polling cycle.
    const direction = position.side === "LONG" ? 1 : -1;
    const unrealizedAtSettlement = (markPrice - position.entry) * direction * position.remainingQty;
    const marginBalance = position.margin + unrealizedAtSettlement;
    const maintenanceMargin = markPrice * position.remainingQty * state.settings.maintenanceMarginRate;
    if (marginBalance <= maintenanceMargin) {
      applyExit(state, position, position.remainingQty, markPrice, "LIQUIDATION", fundingTime);
      return true;
    }
  }
  return false;
}

function updatePosition(state, position, market, now) {
  if (position.dataGapPaused) return;
  if (applyFunding(state, position, market, now)) return;
  const contracts = new Map((market?.candles || []).map((item) => [item.closeTime, item]));
  const availableMarks = Array.isArray(market?.markCandles) ? market.markCandles : [];
  const latestMarkCandle = availableMarks.at(-1);
  if (!latestMarkCandle || now - latestMarkCandle.closeTime > 10 * 60 * 1000) {
    state.enabled = false;
    position.dataGapPaused = true;
    record(state, "DATA_GAP_PAUSE",
      position.symbol + " Futures position paused: mark-price candle feed is stale.", {
        symbol: position.symbol,
        latestMarkCloseTime: latestMarkCandle?.closeTime ?? null,
        now
      });
    return;
  }
  const marks = availableMarks
    .filter((item) => finite(item?.closeTime) && item.closeTime > position.lastMarkCandleTime)
    .sort((a, b) => a.closeTime - b.closeTime);
  let expectedOpenTime = position.lastMarkCandleTime + 1;
  for (const mark of marks) {
    if (!state.positions.some((item) => item.id === position.id)) return;
    const contract = contracts.get(mark.closeTime);
    if (mark.openTime !== expectedOpenTime ||
        mark.closeTime !== mark.openTime + 299999 || !contract ||
        ![mark.open, mark.high, mark.low, mark.close,
          contract.open, contract.high, contract.low, contract.close].every(finite)) {
      state.enabled = false;
      position.dataGapPaused = true;
      record(state, "DATA_GAP_PAUSE",
        position.symbol + " Futures position paused: contract/mark candle history is incomplete.", {
          symbol: position.symbol,
          expectedOpenTime,
          receivedOpenTime: mark.openTime ?? null,
          receivedCloseTime: mark.closeTime ?? null
        });
      return;
    }
    expectedOpenTime = mark.closeTime + 1;
    position.lastMarkCandleTime = mark.closeTime;
    position.lastMarkPrice = mark.close;
    const long = position.side === "LONG";
    const liquidationHit = long
      ? mark.low <= position.liquidationPrice
      : mark.high >= position.liquidationPrice;
    if (liquidationHit) {
      const gap = long ? mark.open < position.liquidationPrice : mark.open > position.liquidationPrice;
      applyExit(state, position, position.remainingQty,
        gap ? mark.open : position.liquidationPrice, "LIQUIDATION", mark.closeTime);
      return;
    }
    const stopHit = long ? contract.low <= position.stop : contract.high >= position.stop;
    const target1Hit = !position.target1Done &&
      (long ? contract.high >= position.target1 : contract.low <= position.target1);
    const target2Hit = long ? contract.high >= position.target2 : contract.low <= position.target2;
    if (stopHit) {
      const gap = long ? contract.open < position.stop : contract.open > position.stop;
      applyExit(state, position, position.remainingQty,
        gap ? contract.open : position.stop,
        position.target1Done ? "BREAKEVEN_STOP" : "STOP_LOSS", mark.closeTime);
      return;
    }
    if (target2Hit) {
      if (target1Hit && !position.target1Done) {
        applyExit(state, position, Math.min(position.remainingQty, position.initialQty * 0.5),
          position.target1, "TAKE_PROFIT_1", mark.closeTime);
        position.target1Done = true;
        if (state.positions.includes(position)) position.stop = position.entry;
      }
      if (state.positions.includes(position)) {
        applyExit(state, position, position.remainingQty, position.target2, "TAKE_PROFIT_2", mark.closeTime);
      }
      return;
    }
    if (target1Hit && !position.target1Done) {
      applyExit(state, position, Math.min(position.remainingQty, position.initialQty * 0.5),
        position.target1, "TAKE_PROFIT_1", mark.closeTime);
      position.target1Done = true;
      if (state.positions.includes(position)) position.stop = position.entry;
    }
  }
}

function openPosition(state, market, signal, now) {
  if (!["LONG", "SHORT"].includes(signal?.decision) ||
      (signal.decision === "SHORT" && !state.settings.allowShort) ||
      !signal.tradePlan || state.positions.some((item) => item.symbol === market.symbol) ||
      state.positions.length >= state.settings.maxOpenPositions) return;
  const entryPrice = currentMark(market, now, state.settings.maxDataAgeMs);
  if (!entryPrice) return;
  const plan = signal.tradePlan;
  const long = signal.decision === "LONG";
  const validLevels = long
    ? plan.stop < entryPrice && plan.target1 > entryPrice && plan.target2 > plan.target1
    : plan.stop > entryPrice && plan.target1 < entryPrice && plan.target2 < plan.target1;
  if (!validLevels || ![plan.stop, plan.target1, plan.target2].every(finite)) return;

  const metrics = getFuturesPaperMetrics(state);
  const riskBudget = metrics.equity * state.settings.riskPerTrade;
  const executionCostRate = state.settings.slippageRate + state.settings.spreadRate / 2;
  const entryFill = long
    ? entryPrice * (1 + executionCostRate)
    : entryPrice * (1 - executionCostRate);
  const stopFill = long
    ? plan.stop * (1 - executionCostRate)
    : plan.stop * (1 + executionCostRate);
  const targetFill = long
    ? plan.target2 * (1 - executionCostRate)
    : plan.target2 * (1 + executionCostRate);
  const riskPerUnit = Math.abs(entryFill - stopFill) +
    (Math.abs(entryFill) + Math.abs(stopFill)) * state.settings.feeRate;
  const rewardPerUnit = Math.abs(targetFill - entryFill) -
    (Math.abs(entryFill) + Math.abs(targetFill)) * state.settings.feeRate;
  const netRewardRisk = riskPerUnit > 0 ? rewardPerUnit / riskPerUnit : 0;
  if (!(riskPerUnit > 0) || netRewardRisk < state.settings.minNetRewardRisk) return;

  const leverage = state.settings.leverage;
  const riskQuantity = riskBudget / riskPerUnit;
  const maxNotional = Math.min(metrics.equity * state.settings.maxLeverage,
    state.balance * leverage);
  const rawQuantity = Math.min(riskQuantity, maxNotional / entryFill);
  const filters = market.filters;
  if (!filters || ![filters.minQty, filters.maxQty, filters.stepSize, filters.minNotional]
    .every(finite) || filters.minQty <= 0 || filters.maxQty < filters.minQty ||
    filters.stepSize <= 0 || filters.minNotional <= 0) return;
  // Floor to the exchange's MARKET_LOT_SIZE step; never round risk upward.
  const steps = Math.floor((rawQuantity + filters.stepSize * 1e-10) / filters.stepSize);
  const quantity = round(steps * filters.stepSize, 12);
  if (!(quantity >= filters.minQty) || quantity > filters.maxQty ||
      !finite(quantity)) return;
  const notional = entryFill * quantity;
  if (notional < filters.minNotional) return;
  const margin = notional / leverage;
  const entryFee = notional * state.settings.feeRate;
  if (margin + entryFee > state.balance) return;

  const liquidationPrice = estimateIsolatedLiquidationPrice({
    side: signal.decision, entryPrice: entryFill, quantity, leverage,
    maintenanceMarginRate: state.settings.maintenanceMarginRate,
    liquidationFeeRate: state.settings.liquidationFeeRate
  });
  if (long ? plan.stop <= liquidationPrice : plan.stop >= liquidationPrice) return;

  const id = makeId();
  const trade = {
    id, symbol: market.symbol, side: signal.decision, status: "OPEN",
    openedAt: new Date(now).toISOString(),
    entryPrice: round(entryFill, 8), initialQty: round(quantity, 10),
    notional: round(notional, 4), leverage,
    initialMargin: round(margin, 6),
    liquidationPrice: round(liquidationPrice, 8),
    stop: round(plan.stop, 8), target1: round(plan.target1, 8), target2: round(plan.target2, 8),
    riskBudget: round(riskBudget, 4),
    estimatedCashRisk: round(riskPerUnit * quantity, 6),
    estimatedRiskPctOfEquity: round(riskPerUnit * quantity / metrics.equity * 100, 3),
    entryFee: round(entryFee, 6), netRewardRisk: round(netRewardRisk, 3),
    netPnl: round(-entryFee, 6), fundingPaid: 0, partialExits: []
  };
  state.balance -= margin + entryFee;
  const lastMarkCandle = market.markCandles?.at(-1);
  state.positions.push({
    id, tradeId: id, symbol: market.symbol, side: signal.decision,
    entry: entryFill, initialQty: quantity, remainingQty: quantity,
    margin, leverage, liquidationPrice, stop: plan.stop, target1: plan.target1, target2: plan.target2,
    target1Done: false, lastMarkPrice: entryPrice,
    lastMarkCandleTime: lastMarkCandle?.closeTime ?? 0,
    lastFundingTime: now, fundingPaid: 0, netPnl: -entryFee
  });
  state.trades.unshift(trade);
  record(state, "ENTRY", market.symbol + " " + signal.decision + " Futures paper position opened", {
    symbol: market.symbol, side: signal.decision,
    quantity: round(quantity, 10), leverage, margin: round(margin, 6),
    entry: round(entryFill, 8), liquidationPrice: round(liquidationPrice, 8)
  });
}

export function processFuturesPaperSnapshot(previousState, markets, signals, now = Date.now()) {
  const state = structuredClone(previousState);
  state.settings.maxOpenPositions = Math.min(5, Math.max(1, Number(state.settings.maxOpenPositions) || 2));
  state.settings.maxLeverage = Math.min(125, Math.max(1, Number(state.settings.maxLeverage) || 5));
  state.settings.leverage = Math.min(state.settings.maxLeverage, Math.max(1, Number(state.settings.leverage) || 5));
  const today = dayKey(now);
  if (state.day !== today) {
    state.day = today;
    state.dailyLockRecorded = false;
    state.dayStartEquity = getFuturesPaperMetrics(state).equity;
    record(state, "DAY_RESET", "Futures paper daily risk lock reset.");
  }
  const marketBySymbol = Object.fromEntries(markets.map((market) => [market.symbol, market]));
  for (const position of [...state.positions]) {
    const market = marketBySymbol[position.symbol];
    if (market) updatePosition(state, position, market, now);
  }
  const hasPausedPosition = state.positions.some((position) => position.dataGapPaused);
  if (hasPausedPosition) state.enabled = false;

  const prices = Object.fromEntries(markets.map((market) => [
    market.symbol, Number(market.markPrice ?? market.price)
  ]));
  const metrics = getFuturesPaperMetrics(state, prices);
  const dailyLocked = metrics.equity <= state.dayStartEquity * (1 - state.settings.dailyLossLimit);
  if (dailyLocked && !state.dailyLockRecorded) {
    state.dailyLockRecorded = true;
    record(state, "DAILY_LOCK", "Daily Futures paper loss limit reached; new positions are blocked.", {
      equity: metrics.equity, dayStartEquity: state.dayStartEquity
    });
  }
  if (state.enabled && !dailyLocked && !hasPausedPosition) {
    for (const market of markets) {
      const signal = signals.find((item) => item.symbol === market.symbol);
      const candle = market.candles?.at(-1);
      if (!candle || !signal || !["LONG", "SHORT"].includes(signal.decision) ||
          state.lastProcessed[market.symbol] === candle.closeTime) continue;
      state.lastProcessed[market.symbol] = candle.closeTime;
      openPosition(state, market, signal, now);
    }
  }
  state.peakEquity = Math.max(state.peakEquity || state.initialBalance, getFuturesPaperMetrics(state, prices).equity);
  return state;
}

export function closeFuturesPaperPosition(previousState, symbol, market, now = Date.now()) {
  const state = structuredClone(previousState);
  const position = state.positions.find((item) => item.symbol === symbol);
  if (!position) return state;
  const price = currentMark(market, now, state.settings.maxDataAgeMs);
  if (!price) return state;
  applyExit(state, position, position.remainingQty, price, "MANUAL_PAPER_CLOSE", now);
  return state;
}
