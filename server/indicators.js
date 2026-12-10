const finite = (value) => Number.isFinite(value);

export function ema(values, period) {
  if (!Array.isArray(values) || values.length < period) return null;
  const multiplier = 2 / (period + 1);
  let current = values.slice(0, period).reduce((sum, value) => sum + value, 0) / period;
  for (const value of values.slice(period)) current = (value - current) * multiplier + current;
  return finite(current) ? current : null;
}

export function rsi(values, period = 14) {
  if (values.length <= period) return null;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i += 1) {
    const change = values[i] - values[i - 1];
    if (change > 0) gains += change;
    else losses -= change;
  }
  let averageGain = gains / period;
  let averageLoss = losses / period;
  for (let i = period + 1; i < values.length; i += 1) {
    const change = values[i] - values[i - 1];
    averageGain = ((averageGain * (period - 1)) + Math.max(change, 0)) / period;
    averageLoss = ((averageLoss * (period - 1)) + Math.max(-change, 0)) / period;
  }
  if (averageLoss === 0) return 100;
  const result = 100 - (100 / (1 + averageGain / averageLoss));
  return finite(result) ? result : null;
}

export function atr(candles, period = 14) {
  if (candles.length <= period) return null;
  const ranges = [];
  for (let i = 1; i < candles.length; i += 1) {
    const candle = candles[i];
    const previousClose = candles[i - 1].close;
    ranges.push(Math.max(
      candle.high - candle.low,
      Math.abs(candle.high - previousClose),
      Math.abs(candle.low - previousClose)
    ));
  }
  const tail = ranges.slice(-period);
  const result = tail.reduce((sum, value) => sum + value, 0) / tail.length;
  return finite(result) ? result : null;
}

export function macd(values) {
  const fast = ema(values, 12);
  const slow = ema(values, 26);
  if (fast === null || slow === null) return null;
  return { line: fast - slow };
}

export function vwap(candles, period = 24) {
  const recent = candles.slice(-period);
  let volumeTotal = 0;
  let valueTotal = 0;
  for (const candle of recent) {
    const typical = (candle.high + candle.low + candle.close) / 3;
    valueTotal += typical * candle.volume;
    volumeTotal += candle.volume;
  }
  if (volumeTotal <= 0) return null;
  const result = valueTotal / volumeTotal;
  return finite(result) ? result : null;
}

export function supportResistance(candles, lookback = 80) {
  const recent = candles.slice(-lookback);
  const supports = [];
  const resistances = [];
  for (let i = 2; i < recent.length - 2; i += 1) {
    const c = recent[i];
    const neighbours = recent.slice(i - 2, i + 3).filter((_, j) => j !== 2);
    if (neighbours.every((n) => c.low <= n.low)) supports.push(c.low);
    if (neighbours.every((n) => c.high >= n.high)) resistances.push(c.high);
  }
  const average = (items) => items.length
    ? items.slice(-5).reduce((sum, value) => sum + value, 0) / Math.min(items.length, 5)
    : null;
  return { support: average(supports), resistance: average(resistances) };
}

export function calculateIndicators(candles) {
  const closes = candles.map((candle) => candle.close);
  const latest = closes.at(-1);
  const ema20 = ema(closes, 20);
  const ema50 = ema(closes, 50);
  const macdValue = macd(closes);
  const levels = supportResistance(candles);
  const values = {
    price: latest ?? null,
    ema20,
    ema50,
    rsi14: rsi(closes, 14),
    atr14: atr(candles, 14),
    macd: macdValue?.line ?? null,
    vwap24: vwap(candles, 24),
    support: levels.support,
    resistance: levels.resistance
  };
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [
    key,
    typeof value === "number" && finite(value) ? value : null
  ]));
}