const finite = (value) => typeof value === "number" && Number.isFinite(value);

/** Build chronological, non-overlapping out-of-sample windows with a separate warm-up period. */
export function buildWalkForwardWindows({ startTime, endTime, warmupDays = 15, testDays = 30, stepDays = testDays }) {
  const day = 24 * 60 * 60 * 1000;
  if (![startTime, endTime, warmupDays, testDays, stepDays].every(finite) ||
      endTime <= startTime || warmupDays <= 0 || testDays <= 0 || stepDays <= 0) {
    throw new Error("Walk-forward zaman aralığı veya pencere ayarları geçersiz.");
  }
  const windows = [];
  for (let testStart = startTime + warmupDays * day; testStart + testDays * day - 1 <= endTime; testStart += stepDays * day) {
    windows.push({
      warmupStart: testStart - warmupDays * day,
      testStart,
      testEnd: testStart + testDays * day - 1
    });
  }
  if (!windows.length) throw new Error("Walk-forward için yeterli tarih aralığı yok.");
  return windows;
}

/** Summarize only out-of-sample fold metrics; no parameter selection is performed here. */
export function summarizeWalkForwardFolds(folds) {
  if (!Array.isArray(folds) || !folds.length) throw new Error("En az bir walk-forward test penceresi gerekli.");
  const rows = folds.map((fold, index) => {
    const metrics = fold?.metrics;
    if (!metrics || !finite(metrics.returnPct) || !finite(metrics.maxDrawdownPct) ||
        !finite(metrics.totalTrades) || !finite(metrics.winRatePct) || !(metrics.profitFactor === null || finite(metrics.profitFactor))) {
      throw new Error("Walk-forward pencere " + (index + 1) + " için metrikler eksik veya geçersiz.");
    }
    return {
      index: index + 1,
      start: fold.start ?? null,
      end: fold.end ?? null,
      returnPct: metrics.returnPct,
      maxDrawdownPct: metrics.maxDrawdownPct,
      totalTrades: metrics.totalTrades,
      winRatePct: metrics.winRatePct,
      profitFactor: metrics.profitFactor
    };
  });
  const returns = rows.map((row) => row.returnPct);
  const positiveFolds = returns.filter((value) => value > 0).length;
  const meanReturnPct = returns.reduce((sum, value) => sum + value, 0) / returns.length;
  const variance = returns.reduce((sum, value) => sum + (value - meanReturnPct) ** 2, 0) / returns.length;
  const meanDrawdownPct = rows.reduce((sum, row) => sum + row.maxDrawdownPct, 0) / rows.length;
  const totalTrades = rows.reduce((sum, row) => sum + row.totalTrades, 0);
  return {
    foldCount: rows.length,
    positiveFolds,
    positiveFoldRatePct: Number((positiveFolds / rows.length * 100).toFixed(2)),
    meanReturnPct: Number(meanReturnPct.toFixed(3)),
    returnStdDevPct: Number(Math.sqrt(variance).toFixed(3)),
    worstFoldReturnPct: Math.min(...returns),
    bestFoldReturnPct: Math.max(...returns),
    meanMaxDrawdownPct: Number(meanDrawdownPct.toFixed(3)),
    totalTrades,
    folds: rows
  };
}
