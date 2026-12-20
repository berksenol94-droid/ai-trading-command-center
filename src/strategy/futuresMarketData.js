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
const nonNegative = (value) => value !== null && value >= 0;

export function normalizeUsdtPerpetualFilters(exchangeInfo, symbols) {
  if (!Array.isArray(symbols) || !Array.isArray(exchangeInfo?.symbols)) return {};
  const allowed = new Set(symbols);
  const result = {};
  for (const item of exchangeInfo.symbols) {
    if (!allowed.has(item?.symbol) || item.status !== "TRADING" ||
        item.contractType !== "PERPETUAL" || item.quoteAsset !== "USDT" ||
        item.marginAsset !== "USDT") continue;
    const filterRows = Array.isArray(item.filters) ? item.filters : [];
    const filters = Object.fromEntries(filterRows
      .filter((filter) => filter && typeof filter.filterType === "string")
      .map((filter) => [filter.filterType, filter]));
    const priceFilter = filters.PRICE_FILTER;
    const marketLot = filters.MARKET_LOT_SIZE;
    const lot = positive(parseFinite(marketLot?.stepSize)) ? marketLot : filters.LOT_SIZE;
    const notionalFilter = filters.NOTIONAL;
    const minNotional = notionalFilter?.minNotional ?? filters.MIN_NOTIONAL?.notional;
    const maxNotional = notionalFilter?.maxNotional;
    const normalized = {
      minPrice: parseFinite(priceFilter?.minPrice),
      maxPrice: parseFinite(priceFilter?.maxPrice),
      tickSize: parseFinite(priceFilter?.tickSize),
      stepSize: parseFinite(lot?.stepSize),
      minQty: parseFinite(lot?.minQty),
      maxQty: parseFinite(lot?.maxQty),
      minNotional: parseFinite(minNotional),
      maxNotional: maxNotional === undefined ? null : parseFinite(maxNotional)
    };
    // Binance PRICE_FILTER values of zero disable that individual rule.
    // Preserve zero maxPrice/tickSize rather than rejecting valid market contracts.
    if (!nonNegative(normalized.minPrice) || !nonNegative(normalized.maxPrice) ||
        !nonNegative(normalized.tickSize) ||
        (normalized.maxPrice > 0 && normalized.maxPrice < normalized.minPrice) ||
        ![normalized.stepSize, normalized.minQty, normalized.maxQty,
          normalized.minNotional].every(positive) ||
        normalized.maxQty < normalized.minQty ||
        (normalized.maxNotional !== null &&
          (!positive(normalized.maxNotional) || normalized.maxNotional < normalized.minNotional))) {
      continue;
    }
    result[item.symbol] = normalized;
  }
  return result;
}
