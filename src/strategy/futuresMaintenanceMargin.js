/**
 * Piecewise USDⓈ-M maintenance-margin calculations for PAPER simulation.
 *
 * Bracket data must be supplied from a trusted, dated public reference or a
 * local fixture. This module intentionally does not call the signed
 * /fapi/v1/leverageBracket USER_DATA endpoint.
 */
const finite = (value) => typeof value === "number" && Number.isFinite(value);

export function normalizeMaintenanceMarginBrackets(input) {
  if (!Array.isArray(input) || input.length === 0) return [];
  const rows = input.map((row) => ({
    notionalFloor: Number(row?.notionalFloor ?? row?.notionalfloor),
    notionalCap: row?.notionalCap == null && row?.notionalcap == null
      ? Infinity
      : Number(row?.notionalCap ?? row?.notionalcap),
    maintMarginRatio: Number(row?.maintMarginRatio ?? row?.maintmarginratio),
    cum: Number(row?.cum ?? 0),
    initialLeverage: row?.initialLeverage == null ? null : Number(row.initialLeverage)
  }));
  if (rows.some((row) =>
    !finite(row.notionalFloor) || row.notionalFloor < 0 ||
    !(row.notionalCap > row.notionalFloor) ||
    !finite(row.maintMarginRatio) || row.maintMarginRatio < 0 || row.maintMarginRatio >= 1 ||
    !finite(row.cum) || row.cum < 0 ||
    (row.initialLeverage !== null && (!finite(row.initialLeverage) || row.initialLeverage < 1))
  )) return [];
  rows.sort((a, b) => a.notionalFloor - b.notionalFloor);
  if (rows[0].notionalFloor !== 0) return [];
  for (let i = 1; i < rows.length; i += 1) {
    if (rows[i].notionalFloor !== rows[i - 1].notionalCap) return [];
  }
  return rows;
}

export function selectMaintenanceMarginBracket(brackets, notional) {
  if (!finite(notional) || notional < 0) return null;
  const tiers = normalizeMaintenanceMarginBrackets(brackets);
  return tiers.find((tier) => notional >= tier.notionalFloor && notional < tier.notionalCap) || null;
}

export function calculateMaintenanceMargin(notional, bracket) {
  if (!finite(notional) || notional < 0 || !bracket ||
      !finite(bracket.maintMarginRatio) || !finite(bracket.cum)) return null;
  return Math.max(0, notional * bracket.maintMarginRatio - bracket.cum);
}

/**
 * Estimate isolated liquidation price with tiered maintenance margin.
 * The tier is reselected against candidate liquidation notional to account
 * for tier crossings. Returns null if tiers are malformed or no stable tier
 * can be resolved; callers may then label a separately configured fallback.
 */
export function estimateTieredLiquidationPrice(position, brackets, liquidationFeeRate = 0.01) {
  const qty = Number(position?.remainingQty);
  const entry = Number(position?.entryPrice);
  const wallet = Number(position?.isolatedWallet);
  const feeRate = Number(liquidationFeeRate);
  const tiers = normalizeMaintenanceMarginBrackets(brackets);
  if (!(qty > 0) || !(entry > 0) || !finite(wallet) || wallet < 0 ||
      !finite(feeRate) || feeRate < 0 || feeRate >= 1 || !tiers.length ||
      !["LONG", "SHORT"].includes(position?.side)) return null;

  let tier = selectMaintenanceMarginBracket(tiers, qty * entry);
  if (!tier) return null;
  for (let attempt = 0; attempt < tiers.length + 2; attempt += 1) {
    const totalRate = tier.maintMarginRatio + feeRate;
    if (totalRate >= 1) return null;
    const candidate = position.side === "LONG"
      ? (qty * entry - wallet - tier.cum) / (qty * (1 - totalRate))
      : (wallet + qty * entry + tier.cum) / (qty * (1 + totalRate));
    if (!(candidate > 0) || !finite(candidate)) return null;
    const nextTier = selectMaintenanceMarginBracket(tiers, qty * candidate);
    if (!nextTier) return null;
    if (nextTier && nextTier.notionalFloor === tier.notionalFloor &&
        nextTier.notionalCap === tier.notionalCap &&
        nextTier.maintMarginRatio === tier.maintMarginRatio && nextTier.cum === tier.cum) {
      return Number(candidate.toFixed(8));
    }
    tier = nextTier;
  }
  return null;
}
