export function computeBuyAndHoldBenchmark({
  candlesBySymbol,
  startTime,
  endTime,
  startingBalance = 100,
  feeRate = 0.0004,
  spreadRate = 0.0002,
  slippageRate = 0.0002
}) {
  const entries = Object.entries(candlesBySymbol || {}).sort(([a], [b]) => a.localeCompare(b));
  if (!entries.length || !(startingBalance > 0) || !(feeRate >= 0) || !(spreadRate >= 0) || !(slippageRate >= 0)) {
    throw new Error("Invalid buy-and-hold benchmark inputs.");
  }
  const allocation = startingBalance / entries.length;
  const perSymbol = {};
  let endingBalance = 0;
  const executionCostRate = slippageRate + spreadRate / 2;
  for (const [symbol, candles] of entries) {
    const sorted = (candles || []).filter((candle) =>
      Number.isFinite(candle.openTime) && Number.isFinite(candle.open) && Number.isFinite(candle.close)
      && candle.openTime >= startTime && candle.openTime <= endTime && candle.open > 0 && candle.close > 0
    ).sort((a, b) => a.openTime - b.openTime);
    if (sorted.length < 2) throw new Error("Insufficient benchmark candles for " + symbol);
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    const entryFill = first.open * (1 + executionCostRate);
    const qty = allocation / (entryFill * (1 + feeRate));
    const entryFee = entryFill * qty * feeRate;
    const exitFill = last.close * (1 - executionCostRate);
    const exitFee = exitFill * qty * feeRate;
    const proceeds = exitFill * qty - exitFee;
    const netPnl = proceeds - allocation;
    endingBalance += proceeds;
    perSymbol[symbol] = {
      candles: sorted.length,
      entryTime: new Date(first.openTime).toISOString(),
      exitTime: new Date(last.closeTime ?? last.openTime).toISOString(),
      entryPrice: Number(entryFill.toFixed(8)),
      exitPrice: Number(exitFill.toFixed(8)),
      netPnl: Number(netPnl.toFixed(6)),
      returnPct: Number((netPnl / allocation * 100).toFixed(4))
    };
  }
  return {
    startingBalance,
    endingBalance: Number(endingBalance.toFixed(6)),
    netPnl: Number((endingBalance - startingBalance).toFixed(6)),
    returnPct: Number(((endingBalance / startingBalance - 1) * 100).toFixed(4)),
    feeRate,
    spreadRate,
    slippageRate,
    executionCostRate,
    allocationPerSymbol: allocation,
    perSymbol
  };
}
