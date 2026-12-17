const finite = (value) => typeof value === "number" && Number.isFinite(value);

export const FUTURES_RISK_DEFAULTS = Object.freeze({
  riskPerTrade: 0.005,
  dailyLossLimit: 0.015,
  maxLeverage: 5,
  maintenanceMarginRate: 0.005,
  liquidationFeeRate: 0.005
});

/**
 * Conservative isolated-margin liquidation estimate.
 * Maintenance and liquidation rates are configurable assumptions, not Binance
 * tier guarantees. Use exchange-specific bracket data before treating this as
 * an exchange liquidation price.
 */
export function estimateIsolatedLiquidationPrice({
  side,
  entryPrice,
  quantity,
  leverage,
  maintenanceMarginRate = FUTURES_RISK_DEFAULTS.maintenanceMarginRate,
  liquidationFeeRate = FUTURES_RISK_DEFAULTS.liquidationFeeRate,
  extraMargin = 0
} = {}) {
  if (!["LONG", "SHORT"].includes(side) ||
      ![entryPrice, quantity, leverage, maintenanceMarginRate, liquidationFeeRate, extraMargin].every(finite) ||
      entryPrice <= 0 || quantity <= 0 || leverage < 1 || leverage > 125 ||
      maintenanceMarginRate < 0 || liquidationFeeRate < 0 ||
      maintenanceMarginRate + liquidationFeeRate >= 1 || extraMargin < 0) {
    throw new Error("Invalid isolated Futures liquidation inputs.");
  }

  const notional = entryPrice * quantity;
  const isolatedMargin = notional / leverage + extraMargin;
  const rate = maintenanceMarginRate + liquidationFeeRate;
  const denominator = side === "LONG"
    ? quantity * (1 - rate)
    : quantity * (1 + rate);
  const numerator = side === "LONG"
    ? notional - isolatedMargin
    : notional + isolatedMargin;
  const price = numerator / denominator;
  if (!finite(price) || price <= 0) {
    return side === "LONG" ? 0 : null;
  }
  return Number(price.toFixed(8));
}

/**
 * Size a virtual USDT-M isolated position by stop risk, then cap notional by
 * available margin and configured leverage. No exchange order is submitted.
 */
export function sizeFuturesPaperPosition({
  side,
  equity,
  entryPrice,
  stopPrice,
  leverage = 1,
  riskPerTrade = FUTURES_RISK_DEFAULTS.riskPerTrade,
  maxLeverage = FUTURES_RISK_DEFAULTS.maxLeverage,
  availableMargin = equity,
  feeRate = 0.0004,
  maintenanceMarginRate = FUTURES_RISK_DEFAULTS.maintenanceMarginRate,
  liquidationFeeRate = FUTURES_RISK_DEFAULTS.liquidationFeeRate,
  extraMargin = 0
} = {}) {
  if (!["LONG", "SHORT"].includes(side) ||
      ![equity, entryPrice, stopPrice, leverage, riskPerTrade, maxLeverage, availableMargin, feeRate].every(finite) ||
      equity <= 0 || entryPrice <= 0 || stopPrice <= 0 ||
      leverage < 1 || maxLeverage < 1 || leverage > maxLeverage ||
      riskPerTrade <= 0 || riskPerTrade > 0.05 ||
      availableMargin < 0 || feeRate < 0) {
    throw new Error("Invalid Futures paper position sizing inputs.");
  }
  const correctStop = side === "LONG" ? stopPrice < entryPrice : stopPrice > entryPrice;
  if (!correctStop) return { accepted: false, reason: "STOP_ON_WRONG_SIDE" };

  const riskBudget = equity * riskPerTrade;
  const riskPerUnit = Math.abs(entryPrice - stopPrice) + (entryPrice + stopPrice) * feeRate;
  if (!(riskPerUnit > 0)) return { accepted: false, reason: "INVALID_STOP_RISK" };

  const riskQuantity = riskBudget / riskPerUnit;
  const maxNotional = Math.min(equity * maxLeverage, availableMargin * leverage);
  const quantity = Math.min(riskQuantity, maxNotional / entryPrice);
  if (!(quantity > 0) || !finite(quantity)) return { accepted: false, reason: "INSUFFICIENT_MARGIN" };

  const notional = quantity * entryPrice;
  const initialMargin = notional / leverage;
  const estimatedLossAtStop = quantity * riskPerUnit;
  const liquidationPrice = estimateIsolatedLiquidationPrice({
    side, entryPrice, quantity, leverage,
    maintenanceMarginRate, liquidationFeeRate, extraMargin
  });
  const stopBeforeLiquidation = side === "LONG"
    ? liquidationPrice === 0 || stopPrice > liquidationPrice
    : liquidationPrice !== null && stopPrice < liquidationPrice;
  if (!stopBeforeLiquidation) {
    return {
      accepted: false,
      reason: "STOP_AT_OR_BEYOND_ESTIMATED_LIQUIDATION",
      riskBudget: Number(riskBudget.toFixed(8)),
      liquidationPrice
    };
  }

  return {
    accepted: true,
    side,
    quantity: Number(quantity.toFixed(10)),
    notional: Number(notional.toFixed(8)),
    leverage,
    initialMargin: Number(initialMargin.toFixed(8)),
    riskBudget: Number(riskBudget.toFixed(8)),
    estimatedLossAtStop: Number(estimatedLossAtStop.toFixed(8)),
    estimatedRiskPct: Number((estimatedLossAtStop / equity * 100).toFixed(4)),
    liquidationPrice,
    liquidationModel: "ISOLATED_ESTIMATE_CONFIGURABLE_MAINTENANCE_RATE"
  };
}

export function isFuturesDailyLossLimitReached({
  startingEquity,
  currentEquity,
  dailyLossLimit = FUTURES_RISK_DEFAULTS.dailyLossLimit
} = {}) {
  if (![startingEquity, currentEquity, dailyLossLimit].every(finite) ||
      startingEquity <= 0 || currentEquity < 0 || dailyLossLimit <= 0 || dailyLossLimit > 0.1) {
    throw new Error("Invalid Futures daily loss guard inputs.");
  }
  return currentEquity <= startingEquity * (1 - dailyLossLimit);
}
