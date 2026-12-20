/**
 * Deterministic USDⓈ-M Futures historical paper backtest.
 * Signals must be keyed to a fully closed candle; fills occur no earlier than
 * the next candle open. This module never calls an exchange or submits orders.
 */
export const FUTURES_BACKTEST_DEFAULTS = Object.freeze({
  startingBalance: 100,
  leverage: 5,
  maxLeverage: 5,
  riskPerTrade: 0.005,
  dailyLossLimit: 0.015,
  feeRate: 0.0004,
  slippageRate: 0.0002,
  spreadRate: 0.0002,
  maintenanceMarginRate: 0.005,
  liquidationFeeRate: 0.01,
  maxOpenPositions: 2,
  minNetRewardRisk: 1.5
});

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const round = (v, n = 6) => Number(Number(v).toFixed(n));
const day = (t) => new Date(t).toISOString().slice(0, 10);
const direction = (side) => side === "LONG" ? 1 : -1;

function normalizeBars(input) {
  const map = new Map();
  for (const bar of input || []) {
    if (![bar.openTime, bar.closeTime, bar.open, bar.high, bar.low, bar.close].every(finite)) continue;
    if (bar.openTime < 0 || bar.closeTime <= bar.openTime || bar.low <= 0 ||
        bar.high < bar.low || bar.open <= 0 || bar.close <= 0 ||
        bar.open < bar.low || bar.open > bar.high || bar.close < bar.low || bar.close > bar.high) continue;
    map.set(bar.closeTime, { ...bar });
  }
  return [...map.values()].sort((a, b) => a.closeTime - b.closeTime);
}

function summarize(trades, start, end, peakDrawdown, fees, funding) {
  const wins = trades.filter(t => t.netPnl > 0);
  const losses = trades.filter(t => t.netPnl < 0);
  const grossWins = wins.reduce((s, t) => s + t.netPnl, 0);
  const grossLosses = Math.abs(losses.reduce((s, t) => s + t.netPnl, 0));
  const sideStats = Object.fromEntries(["LONG", "SHORT"].map(side => {
    const rows = trades.filter(t => t.side === side);
    const sideWins = rows.filter(t => t.netPnl > 0);
    return [side, {
      trades: rows.length,
      wins: sideWins.length,
      losses: rows.filter(t => t.netPnl < 0).length,
      winRatePct: rows.length ? round(sideWins.length / rows.length * 100, 2) : 0,
      netPnl: round(rows.reduce((s, t) => s + t.netPnl, 0), 4)
    }];
  }));
  return {
    startingBalance: round(start, 4), endingBalance: round(end, 4),
    netPnl: round(end - start, 4),
    returnPct: round((end / start - 1) * 100, 3),
    maxDrawdownPct: round(peakDrawdown, 3),
    totalTrades: trades.length, wins: wins.length, losses: losses.length,
    winRatePct: trades.length ? round(wins.length / trades.length * 100, 2) : 0,
    profitFactor: grossLosses ? round(grossWins / grossLosses, 3) : grossWins ? null : 0,
    expectancyPerTrade: trades.length ? round((end - start) / trades.length, 4) : 0,
    estimatedFees: round(fees, 4), fundingNetPaid: round(funding, 4),
    bySide: sideStats
  };
}

/**
 * candlesBySymbol: { BTCUSDT: [{openTime,closeTime,open,high,low,close}] }
 * signalsBySymbol: { BTCUSDT: [{signalCandleCloseTime,decision,tradePlan}] }
 * fundingBySymbol: { BTCUSDT: [{fundingTime,fundingRate,markPrice?}] }
 * The signal timestamp must match a historical candle close. A signal is only
 * eligible on the subsequent candle, preventing same-candle/lookahead fills.
 */
export function runFuturesBacktest({
  candlesBySymbol, markPriceCandlesBySymbol = null, contractInfoBySymbol = null, signalsBySymbol = {}, fundingBySymbol = {},
  startTime = -Infinity, endTime = Infinity, settings: overrides = {}
}) {
  const settings = { ...FUTURES_BACKTEST_DEFAULTS, ...overrides };
  settings.maxLeverage = Math.min(5, Math.max(1, Number(settings.maxLeverage) || 5));
  settings.leverage = Math.min(settings.maxLeverage, Math.max(1, Number(settings.leverage) || 5));
  if (!finite(settings.startingBalance) || !(settings.startingBalance > 0) ||
      !finite(settings.riskPerTrade) || !(settings.riskPerTrade > 0 && settings.riskPerTrade <= 1) ||
      !finite(settings.feeRate) || !(settings.feeRate >= 0) ||
      !finite(settings.slippageRate) || !(settings.slippageRate >= 0) ||
      !finite(settings.spreadRate) || !(settings.spreadRate >= 0) ||
      !finite(settings.dailyLossLimit) || !(settings.dailyLossLimit > 0 && settings.dailyLossLimit <= 1) ||
      !Number.isInteger(settings.maxOpenPositions) || settings.maxOpenPositions < 1 ||
      !finite(settings.minNetRewardRisk) || !(settings.minNetRewardRisk > 0) ||
      !finite(settings.maintenanceMarginRate) || settings.maintenanceMarginRate < 0 ||
      !finite(settings.liquidationFeeRate) || settings.liquidationFeeRate < 0 ||
      settings.maintenanceMarginRate + settings.liquidationFeeRate >= 1) {
    throw new Error("Futures backtest risk/fee settings are invalid.");
  }
  const symbols = Object.keys(candlesBySymbol || {});
  if (!symbols.length) throw new Error("No Futures historical candles supplied.");
  const bars = Object.fromEntries(symbols.map(s => [s, normalizeBars(candlesBySymbol[s])]));
  if (contractInfoBySymbol && symbols.some(symbol => {
    const item = contractInfoBySymbol[symbol];
    return !item || ![item.tickSize, item.stepSize, item.minQty, item.maxQty, item.minNotional]
      .every(value => finite(value) && value > 0) || item.maxQty < item.minQty;
  })) {
    throw new Error("Exchange contract filters are missing or invalid for one or more backtest symbols.");
  }
  const markBars = markPriceCandlesBySymbol
    ? Object.fromEntries(symbols.map(s => [s, normalizeBars(markPriceCandlesBySymbol[s] || [])]))
    : null;
  if (markBars) {
    for (const symbol of symbols) {
      const available = new Set(markBars[symbol].map(bar => bar.closeTime));
      if (bars[symbol].some(bar => !available.has(bar.closeTime))) {
        throw new Error(symbol + " mark-price candles do not cover every contract candle.");
      }
    }
  }
  const previousCloseBySymbol = Object.fromEntries(symbols.map(symbol => {
    const ordered = bars[symbol];
    return [symbol, new Map(ordered.map((bar, index) => [bar.closeTime, index > 0 ? ordered[index - 1].closeTime : null]))];
  }));
  const markBarsByTime = markBars
    ? Object.fromEntries(symbols.map(s => [s, new Map(markBars[s].map(b => [b.closeTime, b]))]))
    : null;
  const signalMaps = Object.fromEntries(symbols.map(s => {
    const map = new Map();
    for (const signal of signalsBySymbol[s] || []) {
      if (finite(signal.signalCandleCloseTime)) map.set(signal.signalCandleCloseTime, signal);
    }
    return [s, map];
  }));
  const funding = Object.fromEntries(symbols.map(s => [s,
    [...(fundingBySymbol[s] || [])].filter(x => finite(x.fundingTime) && Number.isInteger(x.fundingTime) &&
      finite(x.fundingRate) && finite(x.markPrice) && x.markPrice > 0)
      .sort((a, b) => a.fundingTime - b.fundingTime)
  ]));
  const timeline = [...new Set(symbols.flatMap(s => bars[s].map(b => b.closeTime)))]
    .filter(t => t >= startTime && t <= endTime).sort((a, b) => a - b);
  if (timeline.length < 2) throw new Error("At least two chronological candles are required.");
  const byTime = Object.fromEntries(symbols.map(s => [s, new Map(bars[s].map(b => [b.closeTime, b]))]));

  let free = settings.startingBalance;
  let equityPeak = free;
  let maxDrawdownPct = 0;
  let currentDay = "";
  let dayStartEquity = free;
  let dailyLocked = false;
  let totalFees = 0;
  let fundingNetPaid = 0;
  let positions = [];
  let lastMarks = {};
  const trades = [];
  const lastSignalTime = Object.fromEntries(symbols.map(s => [s, 0]));
  const equityCurve = [];

  const equity = marks => free + positions.reduce((sum, p) => {
    const mark = marks[p.symbol] ?? p.entryPrice;
    return sum + p.margin + (mark - p.entryPrice) * direction(p.side) * p.qty;
  }, 0);

  function close(p, rawPrice, reason, time) {
    const adverse = p.side === "LONG" ? 1 - settings.slippageRate - settings.spreadRate / 2
      : 1 + settings.slippageRate + settings.spreadRate / 2;
    const fill = rawPrice * adverse;
    const gross = (fill - p.entryPrice) * direction(p.side) * p.qty;
    const fee = Math.abs(fill * p.qty) * settings.feeRate;
    const liquidationFee = reason === "LIQUIDATION" ? Math.abs(fill * p.qty) * settings.liquidationFeeRate : 0;
    const returned = Math.max(0, p.margin + gross - fee - liquidationFee);
    free += returned;
    const net = p.margin + gross - fee - liquidationFee - p.initialMargin - p.entryFee;
    totalFees += fee + liquidationFee;
    p.trade.netPnl = round(net, 6);
    p.trade.exitPrice = round(fill, 8);
    p.trade.exitReason = reason;
    p.trade.closedAt = time;
    p.trade.status = "CLOSED";
    p.trade.fundingPaid = round(p.fundingPaid, 6);
    positions = positions.filter(x => x !== p);
  }

  function open(symbol, bar, signal, time) {
    if (!signal || !["LONG", "SHORT"].includes(signal.decision) || !signal.tradePlan) return;
    if (positions.some(p => p.symbol === symbol) || positions.length >= settings.maxOpenPositions) return;
    const side = signal.decision;
    const slip = settings.slippageRate + settings.spreadRate / 2;
    const entry = bar.open * (side === "LONG" ? 1 + slip : 1 - slip);
    const plan = signal.tradePlan;
    const filters = contractInfoBySymbol?.[symbol];
    const tickSize = Number(filters?.tickSize || 0);
    const tickDecimals = tickSize > 0
      ? Math.max(0, String(tickSize).split(".")[1]?.length || 0) : 10;
    // Round protective levels conservatively: widen risk, never tighten it by rounding.
    const priceToTick = (value, mode) => {
      if (!(tickSize > 0)) return value;
      const units = value / tickSize;
      const aligned = mode === "DOWN" ? Math.floor(units + 1e-10) : Math.ceil(units - 1e-10);
      return Number((aligned * tickSize).toFixed(tickDecimals));
    };
    const stop = priceToTick(Number(plan.stop), side === "LONG" ? "DOWN" : "UP");
    const target = priceToTick(Number(plan.target2), side === "LONG" ? "UP" : "DOWN");
    const valid = side === "LONG" ? stop > 0 && stop < entry && target > entry
      : stop > entry && target > 0 && target < entry;
    if (!valid) return;
    const riskPerUnit = Math.abs(entry - stop) + (entry + stop) * settings.feeRate;
    const rewardPerUnit = Math.abs(target - entry) - (entry + target) * settings.feeRate;
    const rr = rewardPerUnit / riskPerUnit;
    if (!(riskPerUnit > 0) || rr < settings.minNetRewardRisk) return;
    const markEquity = equity({});
    const riskBudget = markEquity * settings.riskPerTrade;
    const riskQty = riskBudget / riskPerUnit;
    const marginQty = free * settings.leverage / entry;
    const rawQty = Math.min(riskQty, marginQty);
    const stepSize = Number(filters?.stepSize || 0);
    const minQty = Number(filters?.minQty || 0);
    const qtyDecimals = stepSize > 0 ? Math.max(0, String(stepSize).split(".")[1]?.length || 0) : 10;
    // Anchor quantity increments at Binance minQty, matching the live paper-fill filter logic.
    const qty = stepSize > 0
      ? Number((minQty + Math.floor((rawQty - minQty) / stepSize + 1e-10) * stepSize).toFixed(qtyDecimals))
      : rawQty;
    if (!(qty > 0) || !finite(qty)) return;
    const notional = qty * entry;
    if (filters && (qty < minQty || qty > Number(filters.maxQty) ||
        notional < Number(filters.minNotional) ||
        (filters.maxNotional != null && notional > Number(filters.maxNotional)))) return;
    const margin = notional / settings.leverage;
    const entryFee = notional * settings.feeRate;
    if (margin + entryFee > free) return;
    free -= margin + entryFee;
    totalFees += entryFee;
    const trade = {
      symbol, side, status: "OPEN", leverage: settings.leverage,
      marginMode: "ISOLATED", entryPrice: round(entry, 8),
      quantity: round(qty, 10), notional: round(notional, 4),
      initialMargin: round(margin, 4), entryFee: round(entryFee, 6),
      stop: round(stop, 8), target2: round(target, 8),
      netRewardRisk: round(rr, 3), openedAt: time
    };
    trades.push(trade);
    positions.push({ symbol, side, entryPrice: entry, qty, margin,
      initialMargin: margin, entryFee, stop, target, lastFundingTime: time,
      fundingPaid: 0, trade });
  }

  for (let i = 0; i < timeline.length; i += 1) {
    const time = timeline[i];
    const date = day(time);
    if (date !== currentDay) {
      currentDay = date;
      dayStartEquity = equity(lastMarks);
      dailyLocked = false;
    }
    const currentBars = Object.fromEntries(symbols.map(s => [s, byTime[s].get(time)]));
    const marks = Object.fromEntries(symbols.filter(s => currentBars[s]).map(s => [s, currentBars[s].close]));

    // Entry signals are looked up using the previous candle's close timestamp.
    // The current candle open is the earliest permissible fill.
    if (!dailyLocked) {
      for (const symbol of symbols) {
        const bar = currentBars[symbol];
        if (!bar) continue;
        const previousClose = previousCloseBySymbol[symbol].get(bar.closeTime);
        if (!finite(previousClose)) continue;
        const signal = signalMaps[symbol].get(previousClose);
        if (!signal || previousClose <= lastSignalTime[symbol]) continue;
        lastSignalTime[symbol] = previousClose;
        open(symbol, bar, signal, bar.openTime);
      }
    }

    // Funding is settled only for positions open at the funding timestamp.
    for (const p of [...positions]) {
      for (const row of funding[p.symbol]) {
        if (row.fundingTime <= p.lastFundingTime || row.fundingTime > time) continue;
        const mark = row.markPrice;
        if (!finite(mark) || mark <= 0) continue;
        const payment = direction(p.side) * row.fundingRate * mark * p.qty;
        p.margin -= payment;
        p.fundingPaid -= payment;
        fundingNetPaid += payment;
        p.lastFundingTime = row.fundingTime;
      }
    }

    // OHLC ambiguity: if stop and target are both touched, stop wins.
    for (const p of [...positions]) {
      const bar = currentBars[p.symbol];
      if (!bar) continue;
      const long = p.side === "LONG";
      const markBar = markBarsByTime ? markBarsByTime[p.symbol].get(time) : bar;
      const mmr = settings.maintenanceMarginRate + settings.liquidationFeeRate;
      const liquidationPrice = long
        ? (p.entryPrice * p.qty - p.margin) / (p.qty * (1 - mmr))
        : (p.margin + p.entryPrice * p.qty) / (p.qty * (1 + mmr));
      const liquidationHit = finite(liquidationPrice) && liquidationPrice > 0 &&
        (long ? markBar.low <= liquidationPrice : markBar.high >= liquidationPrice);
      const stopHit = long ? bar.low <= p.stop : bar.high >= p.stop;
      const targetHit = long ? bar.high >= p.target : bar.low <= p.target;
      // Liquidation uses mark-price OHLC when supplied; stop/target use contract OHLC.
      // Conservative intrabar ordering: liquidation first, then stop, then target.
      if (liquidationHit) {
        const gap = long ? markBar.open < liquidationPrice : markBar.open > liquidationPrice;
        close(p, gap ? markBar.open : liquidationPrice, "LIQUIDATION", time);
      } else if (stopHit) {
        close(p, long && bar.open < p.stop ? bar.open : !long && bar.open > p.stop ? bar.open : p.stop, "STOP_LOSS", time);
      } else if (targetHit) {
        close(p, long && bar.open > p.target ? bar.open : !long && bar.open < p.target ? bar.open : p.target, "TAKE_PROFIT", time);
      }
    }

    const currentEquity = equity(marks);
    equityPeak = Math.max(equityPeak, currentEquity);
    maxDrawdownPct = Math.max(maxDrawdownPct, equityPeak > 0 ? (equityPeak - currentEquity) / equityPeak * 100 : 0);
    if (dayStartEquity - currentEquity >= dayStartEquity * settings.dailyLossLimit) dailyLocked = true;

    equityCurve.push({ time, equity: round(equity(marks), 4) });
    lastMarks = marks;
  }

  const lastTime = timeline[timeline.length - 1];
  const finalMarks = Object.fromEntries(symbols.map(s => [s, byTime[s].get(lastTime)?.close]).filter(([,v]) => finite(v)));
  for (const p of [...positions]) close(p, finalMarks[p.symbol] || p.entryPrice, "END_OF_TEST", lastTime);
  const endBalance = free;
  if (equityCurve.length) equityCurve[equityCurve.length - 1].equity = round(endBalance, 4);
  const metrics = summarize(trades, settings.startingBalance, endBalance, maxDrawdownPct, totalFees, fundingNetPaid);
  return {
    mode: "BINANCE_USDM_FUTURES_HISTORICAL_PAPER",
    marginMode: "ISOLATED",
    period: { start: timeline[0], end: lastTime, candles: timeline.length },
    settings: { ...settings, exchangeFiltersApplied: Boolean(contractInfoBySymbol) },
    metrics,
    trades: trades.filter(t => t.status === "CLOSED"),
    equityCurve
  };
}
