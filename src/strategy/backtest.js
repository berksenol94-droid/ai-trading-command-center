import { calculateIndicators } from "../../server/indicators.js";
import { evaluateMarket } from "./scanner.js";
import { getDerivativesContextAt } from "./derivativesIntelligence.js";
import { classifyMarketRegime } from "./marketRegime.js";
import { estimateIsolatedLiquidationPrice } from "./futuresRisk.js";

export const BACKTEST_DEFAULTS = Object.freeze({
  startingBalance: 100,
  riskPerTrade: 0.005,
  dailyLossLimit: 0.015,
  maxLeverage: 3,
  feeRate: 0.0004,
  spreadRate: 0.0002,
  slippageRate: 0.0002,
  maxOpenPositions: 3,
  minNetRewardRisk: 2,
  candlesToFetchDays: 45,
  testDays: 30
});

const finite = (value) => typeof value === "number" && Number.isFinite(value);
const round = (value, digits = 6) => Number(Number(value).toFixed(digits));
const DAY_MS = 24 * 60 * 60 * 1000;
const FIVE_MINUTES = 5 * 60 * 1000;

function normalizeCandles(input) {
  const byOpen = new Map();
  for (const candle of input || []) {
    const values = [candle.openTime, candle.open, candle.high, candle.low, candle.close, candle.volume, candle.closeTime];
    if (!values.every(finite) || candle.open <= 0 || candle.close <= 0 || candle.high < candle.low || candle.closeTime <= candle.openTime) continue;
    byOpen.set(candle.openTime, { ...candle });
  }
  return [...byOpen.values()].sort((a, b) => a.openTime - b.openTime);
}

/** Aggregate only complete 5m groups; incomplete higher-timeframe candles are excluded. */
export function aggregateCandles(candles, intervalMinutes) {
  if (![15, 60, 240].includes(intervalMinutes)) throw new Error("Desteklenmeyen zaman dilimi.");
  const intervalMs = intervalMinutes * 60 * 1000;
  const expected = intervalMinutes / 5;
  const groups = new Map();
  for (const candle of candles) {
    const bucket = Math.floor(candle.openTime / intervalMs) * intervalMs;
    if (!groups.has(bucket)) groups.set(bucket, []);
    groups.get(bucket).push(candle);
  }
  const result = [];
  for (const [openTime, group] of [...groups.entries()].sort((a, b) => a[0] - b[0])) {
    group.sort((a, b) => a.openTime - b.openTime);
    if (group.length !== expected) continue;
    let contiguous = true;
    for (let i = 1; i < group.length; i += 1) {
      if (group[i].openTime !== group[i - 1].openTime + FIVE_MINUTES) contiguous = false;
    }
    if (!contiguous || group[0].openTime !== openTime) continue;
    result.push({
      openTime,
      open: group[0].open,
      high: Math.max(...group.map((item) => item.high)),
      low: Math.min(...group.map((item) => item.low)),
      close: group[group.length - 1].close,
      volume: group.reduce((sum, item) => sum + item.volume, 0),
      closeTime: group[group.length - 1].closeTime
    });
  }
  return result;
}

function marketIndicators(frames, symbol, candle) {
  const timeframes = {};
  for (const timeframe of ["5m", "15m", "1h", "4h"]) {
    const series = frames[timeframe];
    timeframes[timeframe] = calculateIndicators(series.slice(-160));
  }
  return {
    symbol,
    price: candle.close,
    candles: [candle],
    timeframes
  };
}

function executionCostRate(settings) {
  return settings.slippageRate + settings.spreadRate / 2;
}

function closeFill(side, rawPrice, costRate) {
  return side === "LONG" ? rawPrice * (1 - costRate) : rawPrice * (1 + costRate);
}

function currentEquity(balance, positions, marks, feeRate, spotMode = false) {
  if (spotMode) {
    return balance + positions.reduce((sum, position) => {
      const price = marks[position.symbol] ?? position.entry;
      return sum + price * position.remainingQty - Math.abs(price * position.remainingQty) * feeRate;
    }, 0);
  }
  const unrealized = positions.reduce((sum, position) => {
    const price = marks[position.symbol] ?? position.entry;
    const direction = position.side === "LONG" ? 1 : -1;
    const gross = (price - position.entry) * direction * position.remainingQty;
    const estimatedExitFee = Math.abs(price * position.remainingQty) * feeRate;
    return sum + gross - estimatedExitFee;
  }, 0);
  return balance + unrealized;
}

function summarise(trades, startingBalance, endingBalance, maxDrawdownPct, fees, spread, slippage, fundingPayments, perSymbol) {
  const closed = trades.filter((trade) => trade.status === "CLOSED");
  const wins = closed.filter((trade) => trade.netPnl > 0);
  const losses = closed.filter((trade) => trade.netPnl < 0);
  const grossWins = wins.reduce((sum, trade) => sum + trade.netPnl, 0);
  const grossLosses = Math.abs(losses.reduce((sum, trade) => sum + trade.netPnl, 0));
  const profitFactor = grossLosses > 0 ? grossWins / grossLosses : grossWins > 0 ? null : 0;
  const breakdown = (items) => {
    const itemWins = items.filter((trade) => trade.netPnl > 0);
    const itemLosses = items.filter((trade) => trade.netPnl < 0);
    const winTotal = itemWins.reduce((sum, trade) => sum + trade.netPnl, 0);
    const lossTotal = Math.abs(itemLosses.reduce((sum, trade) => sum + trade.netPnl, 0));
    return {
      trades: items.length,
      wins: itemWins.length,
      losses: itemLosses.length,
      winRatePct: items.length ? round(itemWins.length / items.length * 100, 2) : 0,
      netPnl: round(items.reduce((sum, trade) => sum + trade.netPnl, 0), 4),
      profitFactor: lossTotal > 0 ? round(winTotal / lossTotal, 3) : winTotal > 0 ? null : 0,
      averageWin: itemWins.length ? round(winTotal / itemWins.length, 4) : 0,
      averageLoss: itemLosses.length ? round(-lossTotal / itemLosses.length, 4) : 0
    };
  };
  const byRegime = Object.fromEntries(["UPTREND", "DOWNTREND", "RANGE", "HIGH_VOLATILITY", "UNKNOWN"].map((regime) => [
    regime, breakdown(closed.filter((trade) => trade.marketRegime === regime))
  ]));
  const byRegimeAndSide = Object.fromEntries(["UPTREND", "DOWNTREND", "RANGE", "HIGH_VOLATILITY", "UNKNOWN"].map((regime) => [
    regime, Object.fromEntries(["LONG", "SHORT"].map((side) => [side, breakdown(closed.filter((trade) => trade.marketRegime === regime && trade.side === side))]))
  ]));
  const bySide = Object.fromEntries(["LONG", "SHORT"].map((side) => [
    side, breakdown(closed.filter((trade) => trade.side === side))
  ]));
  const byExitReason = Object.fromEntries([...new Set(closed.map((trade) => trade.exitReason))]
    .map((reason) => [reason, breakdown(closed.filter((trade) => trade.exitReason === reason))]));
  const byScoreBand = Object.fromEntries(["65-74", "75-84", "85+"].map((band) => {
    const [min, max] = band === "85+" ? [85, Infinity] : band.split("-").map(Number);
    return [band, breakdown(closed.filter((trade) =>
      trade.signalScore !== null && Math.abs(trade.signalScore) >= min && Math.abs(trade.signalScore) <= max
    ))];
  }));
  const averageDurationMinutes = closed.length
    ? round(closed.reduce((sum, trade) => sum + (trade.durationMs || 0), 0) / closed.length / 60000, 2)
    : 0;
  let lossStreak = 0;
  let maxLossStreak = 0;
  for (const trade of [...closed].sort((a, b) => a.closedAt - b.closedAt)) {
    lossStreak = trade.netPnl < 0 ? lossStreak + 1 : 0;
    maxLossStreak = Math.max(maxLossStreak, lossStreak);
  }
  return {
    startingBalance: round(startingBalance, 2),
    endingBalance: round(endingBalance, 2),
    netPnl: round(endingBalance - startingBalance, 4),
    returnPct: round(((endingBalance / startingBalance) - 1) * 100, 3),
    maxDrawdownPct: round(maxDrawdownPct, 3),
    totalTrades: closed.length,
    wins: wins.length,
    losses: losses.length,
    winRatePct: closed.length ? round((wins.length / closed.length) * 100, 2) : 0,
    profitFactor: profitFactor === null ? null : round(profitFactor, 3),
    averageWin: wins.length ? round(grossWins / wins.length, 4) : 0,
    averageLoss: losses.length ? round(-grossLosses / losses.length, 4) : 0,
    expectancyPerTrade: closed.length ? round(closed.reduce((sum, trade) => sum + trade.netPnl, 0) / closed.length, 4) : 0,
    averageDurationMinutes,
    maxConsecutiveLosses: maxLossStreak,
    bySide,
    byRegime,
    byRegimeAndSide,
    byExitReason,
    byScoreBand,
    estimatedFees: round(fees, 4),
    estimatedSpread: round(spread, 4),
    estimatedSlippage: round(slippage, 4),
    estimatedFundingPayments: round(fundingPayments, 4),
    perSymbol
  };
}

/**
 * Historical, closed-candle simulation. Signals are calculated at candle close,
 * entries occur at the next 5m candle open, and stop/target conflicts use stop-first.
 * The evaluator injection is intended for deterministic unit tests only.
 */
export function runBacktest({
  candlesBySymbol,
  startTime,
  endTime,
  settings: overrides = {},
  evaluator = evaluateMarket,
  derivativesBySymbol = null,
  markPriceCandlesBySymbol = null
}) {
  const settings = { ...BACKTEST_DEFAULTS, ...overrides };
  const spotMode = settings.marketType === "SPOT";
  const futuresMode = settings.marketType === "FUTURES";
  if (spotMode && (settings.allowShort !== false || settings.maxLeverage !== 1 || settings.positionSizingMode === "FIXED_PER_POSITION_LEVERAGE")) {
    throw new Error("Spot backtest requires LONG-only and maxLeverage=1.");
  }
  if (futuresMode) {
    const effectiveLeverage = settings.targetLeverage ?? settings.maxLeverage;
    const mmr = settings.maintenanceMarginRate ?? 0.005;
    const liqFee = settings.liquidationFeeRate ?? 0.005;
    if (!finite(settings.maxLeverage) || settings.maxLeverage < 1 || settings.maxLeverage > 125 ||
        !finite(effectiveLeverage) || effectiveLeverage < 1 || effectiveLeverage > settings.maxLeverage ||
        !finite(mmr) || mmr < 0 || !finite(liqFee) || liqFee < 0 || mmr + liqFee >= 1) {
      throw new Error("Futures leverage or liquidation assumptions are invalid.");
    }
    if (!markPriceCandlesBySymbol) {
      throw new Error("Futures backtest requires validated Binance USD-M mark-price candles.");
    }
  }
  if (!(settings.startingBalance > 0) || !(settings.riskPerTrade > 0) ||
      !(settings.maxLeverage > 0) || !(settings.feeRate >= 0) ||
      !(settings.spreadRate >= 0) || !(settings.slippageRate >= 0)) {
    throw new Error("Backtest risk settings geçersiz.");
  }
  const symbols = Object.keys(candlesBySymbol || {});
  if (!symbols.length) throw new Error("Simülasyon için mum verisi bulunamadı.");
  const data = Object.fromEntries(symbols.map((symbol) => {
    const five = normalizeCandles(candlesBySymbol[symbol]);
    return [symbol, {
      "5m": five,
      "15m": aggregateCandles(five, 15),
      "1h": aggregateCandles(five, 60),
      "4h": aggregateCandles(five, 240),
      byClose: new Map(five.map((candle) => [candle.closeTime, candle])),
      pointers: { "5m": -1, "15m": -1, "1h": -1, "4h": -1 }
    }];
  }));
  let markData = null;
  if (futuresMode) {
    if (symbols.some((symbol) => !Array.isArray(markPriceCandlesBySymbol[symbol]) ||
        markPriceCandlesBySymbol[symbol].some((item) => item?.source !== "BINANCE_USDM_MARK_PRICE"))) {
      throw new Error("Futures backtest requires validated Binance USD-M mark-price candles for every symbol.");
    }
    markData = Object.fromEntries(symbols.map((symbol) => {
      const candles = normalizeCandles(markPriceCandlesBySymbol[symbol].map((item) => ({ ...item, volume: 0 })));
      return [symbol, { byClose: new Map(candles.map((item) => [item.closeTime, item])) }];
    }));
  }
  const sharedTimes = [...data[symbols[0]]["5m"]]
    .map((candle) => candle.closeTime)
    .filter((time) => time >= startTime && time <= endTime)
    .filter((time) => symbols.every((symbol) =>
      data[symbol].byClose.has(time) && (!futuresMode || markData[symbol].byClose.has(time))
    ));
  if (sharedTimes.length < 2) throw new Error("Seçilen aralıkta ortak ve eşleşen 5 dakikalık mum sayısı yetersiz.");

  let balance = settings.startingBalance;
  let dayStartEquity = settings.startingBalance;
  let currentDay = "";
  let peakEquity = settings.startingBalance;
  let maxDrawdownPct = 0;
  let totalFees = 0;
  let totalSpread = 0;
  let totalSlippage = 0;
  let totalFundingPayments = 0;
  let dailyLocked = false;
  let positions = [];
  const trades = [];
  const pending = {};
  const perSymbol = Object.fromEntries(symbols.map((symbol) => [symbol, { trades: 0, wins: 0, netPnl: 0 }]));
  const signalDiagnostics = {
    evaluatedCandles: 0,
    technicalCandidates: 0,
    technicalLongCandidates: 0,
    technicalShortCandidates: 0,
    finalLongSignals: 0,
    finalShortSignals: 0,
    longFilteredByDerivatives: 0,
    shortFilteredByDerivatives: 0,
    derivativesConfirmed: 0,
    derivativesFiltered: 0,
    derivativesDataIncomplete: 0,
    dataIncompleteWaits: 0,
    otherWaits: 0
  };
  let lastMarks = {};

  function applyExit(position, qty, rawPrice, reason, candleTime) {
    if (!(qty > 0)) return;
    const spreadRate = settings.spreadRate / 2;
    const fill = closeFill(position.side, rawPrice, executionCostRate(settings));
    const direction = position.side === "LONG" ? 1 : -1;
    const gross = (fill - position.entry) * direction * qty;
    const effectiveFeeRate = settings.feeRate + (reason === "LIQUIDATION" ? (settings.liquidationFeeRate ?? 0.005) : 0);
    const fee = Math.abs(fill * qty) * effectiveFeeRate;
    let net = gross - fee;
    if (futuresMode && reason === "LIQUIDATION" && position.initialMargin > 0) {
      net = Math.max(net, -position.initialMargin - position.netPnl);
    }
    balance += spotMode ? fill * qty - fee : net;
    position.netPnl += net;
    if (futuresMode && position.initialMargin > 0) {
      position.initialMargin = Math.max(0, position.initialMargin * (1 - qty / position.remainingQty));
    }
    position.remainingQty = Math.max(0, position.remainingQty - qty);
    totalFees += fee;
    totalSpread += Math.abs(rawPrice * spreadRate) * qty;
    totalSlippage += Math.abs(rawPrice * settings.slippageRate) * qty;
    position.lastExitPrice = fill;
    if (position.remainingQty <= 1e-10) {
      const trade = trades.find((item) => item.id === position.tradeId);
      if (trade) {
        trade.netPnl = round(position.netPnl, 6);
        trade.exitPrice = round(fill, 8);
        trade.exitReason = reason;
        trade.closedAt = candleTime;
        trade.status = "CLOSED";
        trade.durationMs = candleTime - trade.openedAt;
        perSymbol[position.symbol].trades += 1;
        perSymbol[position.symbol].netPnl += trade.netPnl;
        if (trade.netPnl > 0) perSymbol[position.symbol].wins += 1;
      }
      positions = positions.filter((item) => item.id !== position.id);
    }
  }

  function tryOpen(symbol, bar, signal, now) {
    const plan = signal?.tradePlan;
    if (!plan || !["LONG", "SHORT"].includes(signal.decision)) return;
    if (signal.decision === "SHORT" && settings.allowShort === false) return;
    if (positions.some((position) => position.symbol === symbol) || positions.length >= settings.maxOpenPositions) return;
    const equity = currentEquity(balance, positions, lastMarks, settings.feeRate, spotMode);
    const riskBudget = equity * settings.riskPerTrade;
    if (!(riskBudget > 0) || !finite(riskBudget)) return;
    const isLong = signal.decision === "LONG";
    const costRate = executionCostRate(settings);
    const entryFill = isLong
      ? bar.open * (1 + costRate)
      : bar.open * (1 - costRate);
    const stopFillEstimate = isLong
      ? plan.stop * (1 - costRate)
      : plan.stop * (1 + costRate);
    const target2FillEstimate = isLong
      ? plan.target2 * (1 - costRate)
      : plan.target2 * (1 + costRate);
    const stopIsOnCorrectSide = isLong
      ? plan.stop < entryFill && plan.target2 > entryFill
      : plan.stop > entryFill && plan.target2 < entryFill;
    if (!stopIsOnCorrectSide) return;

    // Size from estimated loss including adverse entry/stop slippage and both-side fees.
    const riskPerUnit = Math.abs(entryFill - stopFillEstimate)
      + (Math.abs(entryFill) + Math.abs(stopFillEstimate)) * settings.feeRate;
    const rewardPerUnit = Math.abs(target2FillEstimate - entryFill)
      - (Math.abs(entryFill) + Math.abs(target2FillEstimate)) * settings.feeRate;
    const netRR = riskPerUnit > 0 ? rewardPerUnit / riskPerUnit : 0;
    if (!(riskPerUnit > 0) || netRR < settings.minNetRewardRisk) return;

    const usedNotional = positions.reduce((sum, position) => sum + position.remainingQty * (lastMarks[position.symbol] || position.entry), 0);
    const fixedLeverageMode = settings.positionSizingMode === "FIXED_PER_POSITION_LEVERAGE";
    // In fixed-leverage comparison mode, each position targets equity × targetLeverage.
    // The cap is applied per position; up to maxOpenPositions may be open concurrently.
    const portfolioExposureCap = equity * settings.maxLeverage * (fixedLeverageMode ? settings.maxOpenPositions : 1);
    const configuredPositionLeverage = futuresMode
      ? (settings.targetLeverage ?? settings.maxLeverage)
      : Math.max(1, settings.targetLeverage || 1);
    const usedInitialMargin = positions.reduce((sum, position) =>
      sum + Number(position.initialMargin || 0), 0);
    const availableInitialMargin = Math.max(0, equity - usedInitialMargin);
    const marginNotionalCap = futuresMode
      ? availableInitialMargin * configuredPositionLeverage
      : Number.POSITIVE_INFINITY;
    const availableNotional = spotMode
      ? Math.max(0, Math.min(equity - usedNotional, balance))
      : Math.max(0, Math.min(portfolioExposureCap - usedNotional, marginNotionalCap));
    const riskQty = riskBudget / riskPerUnit;
    const desiredNotional = fixedLeverageMode
      ? equity * settings.targetLeverage
      : riskQty * entryFill;
    const qty = Math.min(desiredNotional / entryFill, availableNotional / entryFill);
    if (!(qty > 0) || !finite(qty)) return;
    const notional = entryFill * qty;
    const entryFee = notional * settings.feeRate;
    const positionLeverage = futuresMode ? configuredPositionLeverage : Math.max(1, notional / equity);
    const initialMargin = notional / positionLeverage;
    if (notional > equity * settings.maxLeverage + 1e-8 ||
        (futuresMode && initialMargin + usedInitialMargin > equity + 1e-8) ||
        (spotMode ? notional + entryFee > balance : entryFee >= balance)) return;
    const liquidationPrice = futuresMode ? estimateIsolatedLiquidationPrice({
      side: signal.decision, entryPrice: entryFill, quantity: qty, leverage: positionLeverage,
      maintenanceMarginRate: settings.maintenanceMarginRate ?? 0.005,
      liquidationFeeRate: settings.liquidationFeeRate ?? 0.005
    }) : null;
    if (futuresMode && (isLong ? plan.stop <= liquidationPrice : plan.stop >= liquidationPrice)) return;

    const id = symbol + "-" + now;
    balance -= spotMode ? notional + entryFee : entryFee;
    totalFees += entryFee;
    totalSpread += Math.abs(bar.open * (settings.spreadRate / 2)) * qty;
    totalSlippage += Math.abs(bar.open * settings.slippageRate) * qty;
    const trade = {
      id, symbol, side: signal.decision, status: "OPEN",
      openedAt: now, entryPrice: round(entryFill, 8), initialQty: round(qty, 10),
      notional: round(notional, 4), leverage: round(positionLeverage, 3),
      initialMargin: round(initialMargin, 6),
      liquidationPrice: liquidationPrice === null ? null : round(liquidationPrice, 8),
      stop: round(plan.stop, 8), target1: round(plan.target1, 8), target2: round(plan.target2, 8),
      riskBudget: round(riskBudget, 4), entryFee: round(entryFee, 6),
      estimatedCashRisk: round(riskPerUnit * qty, 6),
      estimatedRiskPctOfEquity: round((riskPerUnit * qty / equity) * 100, 3),
      sizingMode: fixedLeverageMode ? "FIXED_PER_POSITION_LEVERAGE" : "RISK_BUDGET",
      netRewardRisk: round(netRR, 3), signalScore: finite(signal.score) ? signal.score : null,
       marketRegime: signal.marketRegime?.regime || "UNKNOWN",
       marketRegimeAtrPct1h: finite(signal.marketRegime?.atrPct1h) ? round(signal.marketRegime.atrPct1h, 4) : null,
      signalReasons: Array.isArray(signal.reasons) ? signal.reasons.slice(0, 8) : [],
      derivativesContext: signal.derivativesContext ? {
        oiChangePct6h: signal.derivativesContext.oiChangePct6h,
        takerBuySellRatio: signal.derivativesContext.takerBuySellRatio,
        globalLongShortRatio: signal.derivativesContext.globalLongShortRatio,
        fundingRate: signal.derivativesContext.fundingRate
      } : null,
      netPnl: -entryFee, partialExits: []
    };
    trades.unshift(trade);
    positions.push({
      id, tradeId: id, symbol, side: signal.decision, entry: entryFill,
      initialQty: qty, remainingQty: qty, stop: plan.stop, target1: plan.target1,
      target2: plan.target2, target1Done: false, netPnl: -entryFee,
      initialMargin, liquidationPrice,
      openedAt: now, lastFundingTime: now, fundingPaid: 0
    });
  }

  for (let index = 0; index < sharedTimes.length; index += 1) {
    const time = sharedTimes[index];
    const date = new Date(time).toISOString().slice(0, 10);
    if (date !== currentDay) {
      currentDay = date;
      dayStartEquity = currentEquity(balance, positions, lastMarks, settings.feeRate, spotMode);
      dailyLocked = false;
      for (const symbol of symbols) delete pending[symbol];
    }
    const bars = Object.fromEntries(symbols.map((symbol) => [symbol, data[symbol].byClose.get(time)]));
    const markBars = futuresMode
      ? Object.fromEntries(symbols.map((symbol) => [symbol, markData[symbol].byClose.get(time)]))
      : null;
    lastMarks = Object.fromEntries(symbols.map((symbol) => [symbol, futuresMode ? markBars[symbol].open : bars[symbol].open]));

    // Signals from the previous closed candle are filled at this candle's open.
    for (const symbol of symbols) {
      if (pending[symbol] && !dailyLocked) tryOpen(symbol, bars[symbol], pending[symbol], time - FIVE_MINUTES + 1);
      delete pending[symbol];
    }

    // Apply each historical funding settlement once while the position is open.
    // Funding events inside a 5m candle are booked before that candle's OHLC exit
    // check because intrabar ordering cannot be reconstructed from OHLC data.
    for (const position of [...positions]) {
      const fundingRows = spotMode ? [] : (derivativesBySymbol?.[position.symbol]?.funding || []);
      for (const funding of fundingRows) {
        const fundingTime = Number(funding?.fundingTime);
        const fundingRate = Number(funding?.fundingRate);
        if (!finite(fundingTime) || !finite(fundingRate) || fundingTime <= position.lastFundingTime || fundingTime > time) continue;
        const markPrice = Number(funding?.markPrice);
        const settlementPrice = finite(markPrice) && markPrice > 0 ? markPrice : bars[position.symbol].close;
        const direction = position.side === "LONG" ? 1 : -1;
        const payment = direction * fundingRate * settlementPrice * position.remainingQty;
        balance -= payment;
        position.netPnl -= payment;
        position.fundingPaid += payment;
        totalFundingPayments += payment;
        position.lastFundingTime = fundingTime;
        const trade = trades.find((item) => item.id === position.tradeId);
        if (trade) trade.fundingPaid = round((trade.fundingPaid || 0) + payment, 8);
      }
    }

    // Evaluate every open position against the full current candle. If stop and target
    // are both touched, stop-first is the conservative assumption.
    for (const position of [...positions]) {
      const candle = bars[position.symbol];
      const isLong = position.side === "LONG";
      if (futuresMode) {
        const markCandle = markBars[position.symbol];
        const liquidationHit = isLong
          ? markCandle.low <= position.liquidationPrice
          : markCandle.high >= position.liquidationPrice;
        if (liquidationHit) {
          const gapThrough = isLong
            ? markCandle.open < position.liquidationPrice
            : markCandle.open > position.liquidationPrice;
          applyExit(position, position.remainingQty,
            gapThrough ? markCandle.open : position.liquidationPrice, "LIQUIDATION", time);
          continue;
        }
      }
      const stopHit = isLong ? candle.low <= position.stop : candle.high >= position.stop;
      const target1Hit = !position.target1Done && (isLong ? candle.high >= position.target1 : candle.low <= position.target1);
      const target2Hit = isLong ? candle.high >= position.target2 : candle.low <= position.target2;
      if (stopHit) {
        // If the candle opens through the stop, model the worse opening price, not the stop level.
        const gapThroughStop = isLong ? candle.open < position.stop : candle.open > position.stop;
        const rawStopFill = gapThroughStop ? candle.open : position.stop;
        const stopReason = gapThroughStop ? "STOP_GAP" : position.target1Done ? "BREAKEVEN_STOP" : "STOP_LOSS";
        applyExit(position, position.remainingQty, rawStopFill, stopReason, time);
      } else if (target2Hit) {
        if (target1Hit && !position.target1Done) {
          const partialQty = Math.min(position.remainingQty, position.initialQty * 0.5);
          applyExit(position, partialQty, position.target1, "TAKE_PROFIT_1", time);
          position.target1Done = true;
          if (positions.includes(position)) position.stop = position.entry;
        }
        if (positions.includes(position)) applyExit(position, position.remainingQty, position.target2, "TAKE_PROFIT_2", time);
      } else if (target1Hit) {
        const partialQty = Math.min(position.remainingQty, position.initialQty * 0.5);
        applyExit(position, partialQty, position.target1, "TAKE_PROFIT_1", time);
        position.target1Done = true;
        if (positions.includes(position)) position.stop = position.entry;
      }
    }

    lastMarks = Object.fromEntries(symbols.map((symbol) => [symbol, futuresMode ? markBars[symbol].close : bars[symbol].close]));
    const equity = currentEquity(balance, positions, lastMarks, settings.feeRate, spotMode);
    peakEquity = Math.max(peakEquity, equity);
    if (peakEquity > 0) maxDrawdownPct = Math.max(maxDrawdownPct, ((peakEquity - equity) / peakEquity) * 100);
    if (equity <= dayStartEquity * (1 - settings.dailyLossLimit)) dailyLocked = true;

    // Compute indicators strictly from candles completed by this timestamp.
    for (const symbol of symbols) {
      const item = data[symbol];
      for (const timeframe of ["5m", "15m", "1h", "4h"]) {
        const series = item[timeframe];
        let pointer = item.pointers[timeframe];
        while (pointer + 1 < series.length && series[pointer + 1].closeTime <= time) pointer += 1;
        item.pointers[timeframe] = pointer;
      }
      if (positions.some((position) => position.symbol === symbol) || dailyLocked) continue;
      const frames = {};
      for (const timeframe of ["5m", "15m", "1h", "4h"]) {
        const series = item[timeframe];
        const end = item.pointers[timeframe] + 1;
        frames[timeframe] = end > 0 ? series.slice(Math.max(0, end - 160), end) : [];
      }
      const market = marketIndicators(frames, symbol, bars[symbol]);
      const derivatives = derivativesBySymbol?.[symbol]
        ? getDerivativesContextAt(derivativesBySymbol[symbol], time)
        : null;
      const signal = evaluator(market, derivatives);
       signal.marketRegime = classifyMarketRegime(market);
      signalDiagnostics.evaluatedCandles += 1;
      const technicalDecision = signal?.technicalDecision ?? signal?.decision;
      if (technicalDecision === "LONG") {
        signalDiagnostics.technicalCandidates += 1;
        signalDiagnostics.technicalLongCandidates += 1;
      } else if (technicalDecision === "SHORT") {
        signalDiagnostics.technicalCandidates += 1;
        signalDiagnostics.technicalShortCandidates += 1;
      }
      if (signal?.decision === "LONG") signalDiagnostics.finalLongSignals += 1;
      else if (signal?.decision === "SHORT") signalDiagnostics.finalShortSignals += 1;
      if (signal?.status === "DERIVATIVES_CONFIRMED_PAPER_SIGNAL") signalDiagnostics.derivativesConfirmed += 1;
      else if (signal?.status === "DERIVATIVES_FILTERED") {
        signalDiagnostics.derivativesFiltered += 1;
        if (technicalDecision === "LONG") signalDiagnostics.longFilteredByDerivatives += 1;
        if (technicalDecision === "SHORT") signalDiagnostics.shortFilteredByDerivatives += 1;
      } else if (signal?.status === "DERIVATIVES_DATA_INCOMPLETE") signalDiagnostics.derivativesDataIncomplete += 1;
      else if (signal?.status === "DATA_INCOMPLETE") signalDiagnostics.dataIncompleteWaits += 1;
      else if (signal?.decision === "WAIT") signalDiagnostics.otherWaits += 1;
      if (["LONG", "SHORT"].includes(signal?.decision) && signal.tradePlan) pending[symbol] = signal;
    }
  }

  // Liquidate any remaining paper positions at the final observed close.
  const finalTime = sharedTimes[sharedTimes.length - 1];
  for (const position of [...positions]) {
    const finalBar = futuresMode
      ? markData[position.symbol].byClose.get(finalTime)
      : data[position.symbol].byClose.get(finalTime);
    if (finalBar) applyExit(position, position.remainingQty, finalBar.close, "END_OF_TEST", finalTime);
  }
  const stats = summarise(
    trades, settings.startingBalance, balance, maxDrawdownPct, totalFees, totalSpread, totalSlippage, totalFundingPayments,
    Object.fromEntries(Object.entries(perSymbol).map(([symbol, item]) => [symbol, {
      ...item,
      netPnl: round(item.netPnl, 4),
      winRatePct: item.trades ? round(item.wins / item.trades * 100, 2) : 0
    }]))
  );
  return {
    mode: "HISTORICAL_PAPER_BACKTEST",
    strategyVersion: "0.1.0",
    period: { start: sharedTimes[0], end: finalTime, candlesPerSymbol: sharedTimes.length },
    settings: {
      marketType: spotMode ? "SPOT" : futuresMode ? "FUTURES" : "DERIVATIVES_RESEARCH",
      startingBalance: settings.startingBalance,
      riskPerTrade: settings.riskPerTrade,
      dailyLossLimit: settings.dailyLossLimit,
      maxLeverage: settings.maxLeverage,
      allowShort: settings.allowShort,
      positionSizingMode: settings.positionSizingMode || "RISK_BUDGET",
      targetLeverage: settings.targetLeverage || null,
      feeRate: settings.feeRate,
      spreadRate: settings.spreadRate,
      slippageRate: settings.slippageRate,
      minNetRewardRisk: settings.minNetRewardRisk
    },
    metrics: { ...stats, signalDiagnostics },
    signalModel: derivativesBySymbol ? "TECHNICAL_PLUS_DERIVATIVES_FILTER" : "TECHNICAL_BASELINE",
    derivativesData: derivativesBySymbol ? Object.fromEntries(symbols.map((symbol) => [symbol, {
      openInterestRows: derivativesBySymbol[symbol]?.openInterest?.length || 0,
      takerFlowRows: derivativesBySymbol[symbol]?.takerFlow?.length || 0,
      globalLongShortRows: derivativesBySymbol[symbol]?.globalLongShort?.length || 0,
      fundingRows: derivativesBySymbol[symbol]?.funding?.length || 0
    }])) : null,
    trades: trades.filter((trade) => trade.status === "CLOSED").sort((a, b) => b.openedAt - a.openedAt)
  };
}

export { DAY_MS, FIVE_MINUTES };
