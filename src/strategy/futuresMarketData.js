/**
 * Strict normalization of Binance USDⓈ-M public exchangeInfo filters.
 * Only active USDT-margined perpetual contracts are eligible for paper fills.
 */
const parseFinite = (value) => {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const positive = (value) => value !== null && value > 0;

export function normalizeUsdtPerpetualFilters(exchangeInfo, symbols) {
  if (!Array.isArray(symbols) || !Array.isArray(exchangeInfo?.symbols)) return {};
  const allowed = new Set(symbols);
  const result = {};
  for (const item of exchangeInfo.symbols) {
    if (!allowed.has(item?.symbol) || item.status !== "TRADING" ||
        item.contractType !== "PERPETUAL" || item.quoteAsset !== "USDT" ||
        item.marginAsset !== "USDT") continue;
    const filters = Object.fromEntries((Array.isArray(item.filters) ? item.filters : [])
      .filter((filter) => filter && typeof filter.filterType === "string")
      .map((filter) => [filter.filterType, filter]));
    const marketLot = filters.MARKET_LOT_SIZE;
    const lot = positive(parseFinite(marketLot?.stepSize)) ? marketLot : filters.LOT_SIZE;
    const notional = filters.NOTIONAL?.minNotional ?? filters.MIN_NOTIONAL?.notional;
    const normalized = {
      tickSize: parseFinite(filters.PRICE_FILTER?.tickSize),
      stepSize: parseFinite(lot?.stepSize),
      minQty: parseFinite(lot?.minQty),
      maxQty: parseFinite(lot?.maxQty),
      minNotional: parseFinite(notional)
    };
    if (![normalized.tickSize, normalized.stepSize, normalized.minQty,
      normalized.maxQty, normalized.minNotional].every(positive) ||
      normalized.maxQty < normalized.minQty) continue;
    result[item.symbol] = normalized;
  }
  return result;
}
