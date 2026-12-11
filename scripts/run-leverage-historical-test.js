import { runBacktest } from "../src/strategy/backtest.js";

const SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT"];
const DAY = 86400000;
const FIVE = 300000;
const now = Date.now();
const testStart = Math.ceil((now - 30 * DAY + 15 * 60 * 1000) / FIVE) * FIVE + 8 * 60 * 60 * 1000;
const downloadStart = Math.floor((testStart - 15 * DAY) / FIVE) * FIVE;
const endTime = now - 1;

async function candles(symbol) {
  const out = [];
  let cursor = downloadStart;
  while (cursor <= endTime) {
    const url = new URL("https://fapi.binance.com/fapi/v1/klines");
    for (const [key, value] of Object.entries({symbol, interval:"5m", startTime:String(cursor), endTime:String(endTime), limit:"1500"})) url.searchParams.set(key,value);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Binance ${symbol} HTTP ${response.status}: ${await response.text()}`);
    const rows = await response.json();
    if (!Array.isArray(rows)) throw new Error(`Invalid klines for ${symbol}`);
    if (!rows.length) break;
    for (const r of rows) {
      const c = {openTime:+r[0],open:+r[1],high:+r[2],low:+r[3],close:+r[4],volume:+r[5],closeTime:+r[6]};
      if (Object.values(c).every(Number.isFinite) && c.closeTime < now) out.push(c);
    }
    const next = Number(rows.at(-1)[0]) + FIVE;
    if (next <= cursor) throw new Error("Pagination stalled: "+symbol);
    cursor = next;
    if (rows.length < 1500) break;
  }
  const unique = new Map(out.map(c=>[c.openTime,c]));
  return [...unique.values()].sort((a,b)=>a.openTime-b.openTime);
}

const pairs = await Promise.all(SYMBOLS.map(async s=>[s,await candles(s)]));
const candlesBySymbol = Object.fromEntries(pairs);
const counts = Object.values(candlesBySymbol).map(x=>x.length);
if (counts.some(n=>n < 8000)) throw new Error("Insufficient candle history: "+counts.join(","));
const results = [3,5,10,20].map(leverage => {
  const r=runBacktest({
    candlesBySymbol,startTime:testStart,endTime,
    settings:{startingBalance:100,maxLeverage:leverage,targetLeverage:leverage,positionSizingMode:"FIXED_PER_POSITION_LEVERAGE"}
  });
  const trades=r.trades;
  return {
    targetLeverage:leverage,period:r.period,metrics:r.metrics,
    averageRealizedLeverage:trades.length?trades.reduce((s,t)=>s+(t.leverage||0),0)/trades.length:0,
    peakRealizedLeverage:Math.max(0,...trades.map(t=>t.leverage||0)),
    averageStopRiskPct:trades.length?trades.reduce((s,t)=>s+(t.estimatedRiskPctOfEquity||0),0)/trades.length:0,
    liquidationModel:"NOT MODELED",funding:"NOT MODELED"
  };
});
const report={generatedAt:new Date().toISOString(),source:"Binance USD-M Futures public 5m klines",symbols:SYMBOLS,candleCounts:Object.fromEntries(pairs.map(([s,c])=>[s,c.length])),testStart:new Date(testStart).toISOString(),endTime:new Date(endTime).toISOString(),startingBalance:100,feeRate:0.0004,slippageRate:0.0002,results};
console.log(JSON.stringify(report,null,2));
