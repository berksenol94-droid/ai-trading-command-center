const finite = (value) => typeof value === "number" && Number.isFinite(value);
const DAY_MS = 24 * 60 * 60 * 1000;

function emaSeries(values, period) {
  if (values.length < period) return [];
  const multiplier = 2 / (period + 1);
  let current = values.slice(0, period).reduce((sum, value) => sum + value, 0) / period;
  const output = Array(period - 1).fill(null);
  output.push(current);
  for (let i = period; i < values.length; i += 1) {
    current += (values[i] - current) * multiplier;
    output.push(current);
  }
  return output;
}

function macdHistogram(closes) {
  const fast = emaSeries(closes, 12);
  const slow = emaSeries(closes, 26);
  const line = closes.map((_, i) => fast[i] == null || slow[i] == null ? null : fast[i] - slow[i]);
  const valid = line.map((value) => value ?? 0);
  const signal = emaSeries(valid, 9);
  return line.map((value, i) => value == null || signal[i] == null ? null : value - signal[i]);
}

function validCandles(input) {
  return (input || []).filter((c) =>
    c && [c.openTime, c.open, c.high, c.low, c.close, c.volume, c.closeTime].every(finite) &&
    c.open > 0 && c.low > 0 && c.high >= c.low && c.closeTime > c.openTime
  ).sort((a, b) => a.openTime - b.openTime)
    .filter((c, i, all) => c.closeTime < Date.now() && (i === 0 || c.openTime !== all[i - 1].openTime));
}

/**
 * Describes daily downside momentum using completed daily candles only.
 * This is a research context, not a trade instruction or probability estimate.
 */
export function analyzeDailyStructure(input, options = {}) {
  const candles = validCandles(input);
  const minimumCandles = options.minimumCandles ?? 35;
  if (candles.length < minimumCandles) {
    return { status: "DATA_INCOMPLETE", decision: "WAIT", reasons: ["En az " + minimumCandles + " kapanmış günlük mum gerekli."], metrics: null };
  }

  const closes = candles.map((c) => c.close);
  const latest = candles.at(-1);
  const previous = candles.at(-2);
  const histogram = macdHistogram(closes);
  const macdNow = histogram.at(-1);
  const macdPrevious = histogram.at(-2);
  const ema20 = emaSeries(closes, 20).at(-1);
  const averageVolume = candles.slice(-21, -1).reduce((sum, c) => sum + c.volume, 0) / 20;
  const bodyPct = ((latest.close - latest.open) / latest.open) * 100;
  const rangePct = ((latest.high - latest.low) / latest.open) * 100;
  const volumeRatio = averageVolume > 0 ? latest.volume / averageVolume : null;
  const bodyAbs = (c) => Math.abs(c.close - c.open) / c.open * 100;
  const bodyExpansion = bodyAbs(latest) > bodyAbs(previous);
  const bearishCandle = latest.close < latest.open;
  const bearishMacd = finite(macdNow) && macdNow < 0;
  const macdWorsening = finite(macdNow) && finite(macdPrevious) && macdNow < macdPrevious;
  const belowEma20 = finite(ema20) && latest.close < ema20;
  const highVolume = finite(volumeRatio) && volumeRatio >= (options.highVolumeRatio ?? 1.5);
  const bearishScore = [bearishCandle, bodyExpansion, bearishMacd, macdWorsening, belowEma20, highVolume]
    .filter(Boolean).length;
  const lowerWick = Math.max(0, Math.min(latest.open, latest.close) - latest.low);
  const totalRange = latest.high - latest.low;
  const lowerWickRatio = totalRange > 0 ? lowerWick / totalRange : 0;
  const macdRecovering = finite(macdNow) && finite(macdPrevious) && macdNow > macdPrevious;
  const reboundWatch = bearishCandle && rangePct >= (options.largeRangePct ?? 5) &&
    lowerWickRatio >= (options.lowerWickRatio ?? 0.3) && macdRecovering;
  const decision = bearishScore >= 4 ? "SHORT_WATCH"
    : reboundWatch ? "REBOUND_WATCH" : "WAIT";

  const reasons = [];
  if (bearishCandle) reasons.push("Son günlük mum kırmızı kapandı.");
  if (bodyExpansion) reasons.push("Son mumun gövdesi bir önceki günlük mumdan büyük.");
  if (bearishMacd) reasons.push("MACD histogramı sıfırın altında.");
  if (macdWorsening) reasons.push("MACD histogramı önceki güne göre daha negatif.");
  if (belowEma20) reasons.push("Günlük kapanış EMA20 altında.");
  if (highVolume) reasons.push("Hacim 20 günlük ortalamanın " + volumeRatio.toFixed(2) + " katı.");
  if (reboundWatch) reasons.push("Geniş günlük aralık, belirgin alt fitil ve MACD histogramında toparlanma birlikte görüldü.");
  if (!reasons.length) reasons.push("Günlük düşüş veya tepki izleme koşulları birlikte oluşmadı.");

  return {
    status: "OK",
    decision,
    score: bearishScore,
    asOf: latest.closeTime,
    reasons,
    metrics: {
      open: latest.open, high: latest.high, low: latest.low, close: latest.close,
      dailyChangePct: bodyPct, highLowRangePct: rangePct,
      volumeRatio: finite(volumeRatio) ? volumeRatio : null,
      macdHistogram: finite(macdNow) ? macdNow : null,
      previousMacdHistogram: finite(macdPrevious) ? macdPrevious : null,
      ema20: finite(ema20) ? ema20 : null,
      lowerWickRatio
    },
    note: "Yalnızca kapanmış günlük mumlar. İzleme etiketi olasılık veya emir değildir; tek başına SHORT/LONG açmaz."
  };
}

export { macdHistogram };
