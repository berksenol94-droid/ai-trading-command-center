import { evaluateMarket } from "./scanner.js";

export const DERIVATIVE_PERIOD_MS = 2 * 60 * 60 * 1000;
const MAX_AGE = {
  openInterest: 5 * 60 * 60 * 1000,
  taker: 5 * 60 * 60 * 1000,
  longShort: 5 * 60 * 60 * 1000,
  funding: 16 * 60 * 60 * 1000
};
const finite = (value) => typeof value === "number" && Number.isFinite(value);

function latestAtOrBefore(rows, timestamp, key) {
  if (!Array.isArray(rows) || !rows.length) return null;
  let low = 0;
  let high = rows.length - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (rows[middle][key] <= timestamp) {
      found = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return found >= 0 ? rows[found] : null;
}

export function getDerivativesContextAt(history, timestamp) {
  const oiRows = Array.isArray(history?.openInterest) ? history.openInterest : [];
  const takerRows = Array.isArray(history?.takerFlow) ? history.takerFlow : [];
  const ratioRows = Array.isArray(history?.globalLongShort) ? history.globalLongShort : [];
  const fundingRows = Array.isArray(history?.funding) ? history.funding : [];

  // OI and global long/short timestamps represent the completed period end.
  const oi = latestAtOrBefore(oiRows, timestamp, "timestamp");
  const longShort = latestAtOrBefore(ratioRows, timestamp, "timestamp");
  // Binance documents taker-volume timestamp as period start; expose it only after period close.
  const taker = latestAtOrBefore(takerRows, timestamp, "availableAt");
  const funding = latestAtOrBefore(fundingRows, timestamp, "fundingTime");

  const latestOiTime = oi?.timestamp;
  const previousOi = finite(latestOiTime)
    ? latestAtOrBefore(oiRows, latestOiTime - 6 * 60 * 60 * 1000, "timestamp")
    : null;
  const oiValue = Number(oi?.sumOpenInterestValue);
  const previousOiValue = Number(previousOi?.sumOpenInterestValue);
  const oiChangeWindowHours = previousOi?.timestamp != null && finite(latestOiTime)
    ? (latestOiTime - previousOi.timestamp) / (60 * 60 * 1000)
    : null;
  const oiChangePct6h = previousOiValue > 0 && finite(oiValue) &&
    finite(oiChangeWindowHours) && oiChangeWindowHours >= 4 && oiChangeWindowHours <= 8
    ? ((oiValue / previousOiValue) - 1) * 100
    : null;
  const takerRatio = Number(taker?.buySellRatio);
  const longAccount = Number(longShort?.longAccount);
  const shortAccount = Number(longShort?.shortAccount);
  const reportedRatio = Number(longShort?.longShortRatio);
  const globalRatio = longAccount > 0 && shortAccount > 0
    ? longAccount / shortAccount
    : reportedRatio;
  const fundingRate = Number(funding?.fundingRate);
  const ages = {
    openInterestMs: finite(oi?.timestamp) ? timestamp - oi.timestamp : null,
    takerMs: finite(taker?.availableAt) ? timestamp - taker.availableAt : null,
    longShortMs: finite(longShort?.timestamp) ? timestamp - longShort.timestamp : null,
    fundingMs: finite(funding?.fundingTime) ? timestamp - funding.fundingTime : null
  };
  const ready =
    finite(oiValue) && oiValue > 0 && ages.openInterestMs >= 0 && ages.openInterestMs <= MAX_AGE.openInterest &&
    finite(oiChangePct6h) && previousOiValue > 0 &&
    finite(takerRatio) && takerRatio > 0 && ages.takerMs >= 0 && ages.takerMs <= MAX_AGE.taker &&
    finite(globalRatio) && globalRatio > 0 && ages.longShortMs >= 0 && ages.longShortMs <= MAX_AGE.longShort &&
    finite(fundingRate) && ages.fundingMs >= 0 && ages.fundingMs <= MAX_AGE.funding;

  return {
    available: ready,
    asOf: timestamp,
    source: "Binance USDⓈ-M public derivatives history",
    period: "2h",
    openInterestValue: finite(oiValue) ? oiValue : null,
    oiChangePct6h: finite(oiChangePct6h) ? oiChangePct6h : null,
    oiChangeWindowHours: finite(oiChangeWindowHours) ? oiChangeWindowHours : null,
    takerBuySellRatio: finite(takerRatio) ? takerRatio : null,
    buyVolume: Number.isFinite(Number(taker?.buyVol)) ? Number(taker.buyVol) : null,
    sellVolume: Number.isFinite(Number(taker?.sellVol)) ? Number(taker.sellVol) : null,
    globalLongShortRatio: finite(globalRatio) ? globalRatio : null,
    longAccountPct: Number.isFinite(Number(longShort?.longAccount)) ? Number(longShort.longAccount) : null,
    shortAccountPct: Number.isFinite(Number(longShort?.shortAccount)) ? Number(longShort.shortAccount) : null,
    fundingRate: finite(fundingRate) ? fundingRate : null,
    timestamps: {
      openInterest: finite(oi?.timestamp) ? oi.timestamp : null,
      taker: finite(taker?.availableAt) ? taker.availableAt : null,
      globalLongShort: finite(longShort?.timestamp) ? longShort.timestamp : null,
      funding: finite(funding?.fundingTime) ? funding.fundingTime : null
    },
    ages
  };
}

function classifyCrowding(context, options) {
  const oiBuilding = context.oiChangePct6h >= options.oiBuildThresholdPct;
  const longRatio = context.globalLongShortRatio;
  const funding = context.fundingRate;
  const longEvidence = Number(longRatio >= options.longRatioThreshold) + Number(funding >= options.fundingCrowdingThreshold);
  const shortEvidence = Number(longRatio <= options.shortRatioThreshold) + Number(funding <= -options.fundingCrowdingThreshold);
  return {
    oiBuilding,
    longCrowded: oiBuilding && longEvidence === 2,
    shortCrowded: oiBuilding && shortEvidence === 2,
    longEvidence,
    shortEvidence
  };
}

export const DERIVATIVE_FILTER_DEFAULTS = Object.freeze({
  longRatioThreshold: 1.10,
  shortRatioThreshold: 0.90,
  fundingCrowdingThreshold: 0.0001,
  oiBuildThresholdPct: 0.10,
  longTakerConfirmation: 1.02,
  shortTakerConfirmation: 0.98
});

/**
 * Applies a conservative derivatives/liquidation-crowding veto to the existing technical signal.
 * It never invents liquidation price levels. It uses OI + funding + global account ratio
 * as a crowded-side proxy, then requires taker flow to agree with the technical setup.
 */
export function evaluateMarketWithDerivatives(market, context, overrides = {}) {
  // This module is an isolated derivatives-research evaluator; the production spot scanner remains LONG-only.
  const base = evaluateMarket(market, { allowShort: true });
  if (base.decision === "WAIT") return { ...base, technicalDecision: base.decision, technicalScore: base.score, derivativesContext: context || null };
  if (!context?.available) {
    return {
      ...base,
      technicalDecision: base.decision,
      technicalScore: base.score,
      decision: "WAIT",
      tradePlan: null,
      status: "DERIVATIVES_DATA_INCOMPLETE",
      reasons: [...base.reasons, "Türev verileri eksik veya bayat; OI, funding, global long/short ve taker akışı teyidi bekleniyor."],
      invalidation: "Güvenilir ve zaman uyumlu türev verisi gelmeden sinyal geçerli sayılmaz.",
      derivativesContext: context || null
    };
  }

  const options = { ...DERIVATIVE_FILTER_DEFAULTS, ...overrides };
  const crowding = classifyCrowding(context, options);
  const flow = context.takerBuySellRatio;
  const direction = base.decision;
  const reasons = [...base.reasons];
  reasons.push("OI 6s değişimi: " + context.oiChangePct6h.toFixed(3) + "%");
  reasons.push("Taker alım/satım oranı: " + flow.toFixed(3));
  reasons.push("Global long/short hesap oranı: " + context.globalLongShortRatio.toFixed(3));
  reasons.push("Funding: " + (context.fundingRate * 100).toFixed(4) + "%");

  let blockReason = "";
  if (direction === "LONG") {
    if (crowding.longCrowded) blockReason = "Açık pozisyon artışıyla birlikte long tarafı funding ve hesap oranında kalabalık; long squeeze riski.";
    else if (flow < options.longTakerConfirmation) blockReason = "Taker alım akışı LONG girişini doğrulamıyor.";
  } else {
    if (crowding.shortCrowded) blockReason = "Açık pozisyon artışıyla birlikte short tarafı funding ve hesap oranında kalabalık; short squeeze riski.";
    else if (flow > options.shortTakerConfirmation) blockReason = "Taker satış akışı SHORT girişini doğrulamıyor.";
  }

  if (blockReason) {
    return {
      ...base,
      technicalDecision: base.decision,
      technicalScore: base.score,
      decision: "WAIT",
      score: base.score,
      tradePlan: null,
      status: "DERIVATIVES_FILTERED",
      reasons: [...reasons, "Türev filtresi: " + blockReason],
      invalidation: "Taker akışı ve pozisyon kalabalıklığı yeniden teyit edilene kadar bekle.",
      derivativesContext: { ...context, crowding }
    };
  }

  return {
    ...base,
    technicalDecision: base.decision,
    technicalScore: base.score,
    status: "DERIVATIVES_CONFIRMED_PAPER_SIGNAL",
    reasons: [...reasons, crowding.longCrowded ? "Long tarafı kalabalık." : crowding.shortCrowded ? "Short tarafı kalabalık." : "Aşırı tek taraflı pozisyon kalabalığı tespit edilmedi."],
    derivativesContext: { ...context, crowding }
  };
}
