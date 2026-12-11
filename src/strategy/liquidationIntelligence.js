const MAX_EVENTS = 5000;
const WINDOW_MS = 24 * 60 * 60 * 1000;

export function normalizeForceOrderMessage(message, receivedAt = Date.now()) {
  const payload = message?.data || message;
  const order = payload?.o;
  if (payload?.e !== "forceOrder" || !order || order.X !== "FILLED") return null;
  const symbol = String(order.s || "").toUpperCase();
  const side = String(order.S || "").toUpperCase();
  const price = Number(order.ap || order.p);
  const quantity = Number(order.z || order.q);
  const timestamp = Number(payload.E || order.T || receivedAt);
  if (!/^(BTC|ETH|SOL)USDT$/.test(symbol) || !["BUY", "SELL"].includes(side) ||
      !(price > 0) || !(quantity > 0) || !Number.isFinite(timestamp)) return null;
  return {
    id: symbol + ":" + timestamp + ":" + side + ":" + price + ":" + quantity,
    symbol,
    // A forced SELL closes a long; a forced BUY closes a short.
    liquidatedSide: side === "SELL" ? "LONG" : "SHORT",
    executionSide: side,
    price,
    quantity,
    notionalUsd: price * quantity,
    timestamp,
    source: "Binance USDⓈ-M forceOrder stream"
  };
}

export function aggregateLiquidationClusters(events, symbol, currentPrice, now = Date.now(), options = {}) {
  const windowMs = options.windowMs ?? WINDOW_MS;
  const bucketPct = options.bucketPct ?? 0.25;
  if (!(currentPrice > 0) || !(bucketPct > 0)) return { available: false, reason: "Geçerli fiyat veya küme aralığı yok.", clusters: [] };
  const recent = (Array.isArray(events) ? events : []).filter((event) =>
    event.symbol === symbol && event.timestamp <= now && now - event.timestamp <= windowMs &&
    event.price > 0 && event.notionalUsd > 0
  );
  if (!recent.length) return {
    available: false,
    reason: "Bu oturumda henüz gözlemlenmiş likidasyon olayı yok.",
    clusters: [],
    observedEvents: 0,
    windowMs
  };
  const buckets = new Map();
  for (const event of recent) {
    const key = Math.round((Math.log(event.price / currentPrice) / Math.log(1 + bucketPct / 100)));
    const bucket = buckets.get(key) || {
      key, weightedPrice: 0, notionalUsd: 0, events: 0, longLiquidationsUsd: 0, shortLiquidationsUsd: 0
    };
    bucket.weightedPrice += event.price * event.notionalUsd;
    bucket.notionalUsd += event.notionalUsd;
    bucket.events += 1;
    if (event.liquidatedSide === "LONG") bucket.longLiquidationsUsd += event.notionalUsd;
    else bucket.shortLiquidationsUsd += event.notionalUsd;
    buckets.set(key, bucket);
  }
  const clusters = [...buckets.values()].map((bucket) => ({
    price: bucket.weightedPrice / bucket.notionalUsd,
    notionalUsd: bucket.notionalUsd,
    events: bucket.events,
    longLiquidationsUsd: bucket.longLiquidationsUsd,
    shortLiquidationsUsd: bucket.shortLiquidationsUsd,
    distancePct: ((bucket.weightedPrice / bucket.notionalUsd / currentPrice) - 1) * 100,
    classification: bucket.weightedPrice / bucket.notionalUsd >= currentPrice ? "ABOVE_PRICE" : "BELOW_PRICE"
  })).sort((a, b) => b.notionalUsd - a.notionalUsd);
  return {
    available: true,
    source: "Binance USDⓈ-M forceOrder stream",
    observedEvents: recent.length,
    windowMs,
    bucketPct,
    currentPrice,
    clusters: clusters.slice(0, 12)
  };
}

export const LIQUIDATION_EVENT_LIMIT = MAX_EVENTS;
export const LIQUIDATION_WINDOW_MS = WINDOW_MS;
