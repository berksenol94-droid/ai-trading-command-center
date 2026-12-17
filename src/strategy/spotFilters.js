const number = (value) => Number.isFinite(Number(value)) ? Number(value) : null;

export function parseSpotSymbolFilters(symbolInfo) {
  if (!symbolInfo || symbolInfo.status !== "TRADING" || symbolInfo.isSpotTradingAllowed === false) return null;
  const filters = Object.fromEntries((symbolInfo.filters || []).map((filter) => [filter.filterType, filter]));
  const lot = filters.MARKET_LOT_SIZE?.stepSize && Number(filters.MARKET_LOT_SIZE.stepSize) > 0
    ? filters.MARKET_LOT_SIZE
    : filters.LOT_SIZE;
  const notional = filters.NOTIONAL || filters.MIN_NOTIONAL;
  const stepSize = number(lot?.stepSize);
  const minQty = number(lot?.minQty);
  const maxQty = number(lot?.maxQty);
  const minNotional = number(notional?.minNotional);
  if (!Number.isFinite(stepSize) || !(stepSize > 0) || !Number.isFinite(minQty) || !(minQty >= 0)
    || !Number.isFinite(maxQty) || !(maxQty > 0) || !Number.isFinite(minNotional) || !(minNotional >= 0)) return null;
  return { stepSize, minQty, maxQty, minNotional, source: "BINANCE_SPOT_EXCHANGE_INFO" };
}

export function normalizeSpotQuantity(rawQuantity, referencePrice, filters) {
  if (!filters || !Number.isFinite(rawQuantity) || rawQuantity <= 0
    || !Number.isFinite(referencePrice) || referencePrice <= 0) {
    return { valid: false, quantity: 0, reason: "MISSING_OR_INVALID_EXCHANGE_FILTERS" };
  }
  const { stepSize, minQty, maxQty, minNotional } = filters;
  if (!Number.isFinite(stepSize) || !(stepSize > 0) || !Number.isFinite(minQty) || !(minQty >= 0)
    || !Number.isFinite(maxQty) || !(maxQty > 0) || !Number.isFinite(minNotional) || !(minNotional >= 0)) {
    return { valid: false, quantity: 0, reason: "INVALID_EXCHANGE_FILTERS" };
  }
  const steps = Math.floor((rawQuantity + stepSize * 1e-10) / stepSize);
  const decimals = Math.max(0, (String(stepSize).split(".")[1] || "").length);
  const quantity = Number((steps * stepSize).toFixed(Math.min(12, decimals + 2)));
  const notional = quantity * referencePrice;
  if (!(quantity >= minQty) || quantity > maxQty) return { valid: false, quantity: 0, reason: "QUANTITY_OUT_OF_BOUNDS" };
  if (notional < minNotional) return { valid: false, quantity: 0, reason: "BELOW_MIN_NOTIONAL" };
  if (quantity > rawQuantity + 1e-10) return { valid: false, quantity: 0, reason: "ROUNDING_EXCEEDED_RISK_BUDGET" };
  return { valid: true, quantity, notional, reason: null };
}
