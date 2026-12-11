import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeCoinGecko,
  normalizeCmcDerivatives,
  normalizeCmcLiquidations,
  normalizeCryptoBook,
  createMarketIntelligenceService
} from "./marketIntelligence.js";

test("CoinGecko market rows normalize by canonical symbol", () => {
  const result = normalizeCoinGecko([
    { id: "bitcoin", symbol: "btc", current_price: 65000, market_cap: 1e12, total_volume: 3e10, price_change_percentage_24h: 2.4, market_cap_rank: 1, last_updated: "2026-12-11T10:00:00Z" },
    { id: "ethereum", symbol: "eth", current_price: 3000, market_cap: 3e11, total_volume: 1e10, price_change_percentage_24h: -1.2, market_cap_rank: 2 }
  ]);
  assert.equal(result.BTC.priceUsd, 65000);
  assert.equal(result.BTC.change24hPct, 2.4);
  assert.equal(result.ETH.change24hPct, -1.2);
  assert.equal(result.SOL, null);
});

test("CoinMarketCap derivatives prefer Binance perpetual USDT pair", () => {
  const payload = {
    data: { market_pairs: [
      {
        category: "perpetual",
        exchange: { exchange_name: "Other Venue", exchange_slug: "other" },
        market_pair_symbol: "BTC/USDT",
        market_pair_quote: { symbol: "USDT" },
        exchange_reported_quotes: [{ convert_symbol: "USD", open_interest: 999, funding_rate: 0.01, index_price: 10, index_basis: 0.1, volume_24h_quote: 1000 }]
      },
      {
        category: "perpetual",
        exchange: { exchange_name: "Binance", exchange_slug: "binance" },
        market_pair_symbol: "BTC/USDT",
        market_pair_quote: { symbol: "USDT" },
        exchange_reported_quotes: [{ convert_symbol: "USD", open_interest: 123456, funding_rate: 0.0001, index_price: 65001, index_basis: 0.0002, volume_24h_quote: 2e9, last_updated: "2026-12-11T10:00:00Z" }]
      }
    ]}
  };
  const result = normalizeCmcDerivatives(payload, "BTC");
  assert.equal(result.exchange, "Binance");
  assert.equal(result.isBinance, true);
  assert.equal(result.openInterest, 123456);
  assert.equal(result.fundingRate, 0.0001);
});

test("CoinMarketCap liquidations map per-coin 1h, 4h and 24h totals", () => {
  const result = normalizeCmcLiquidations({
    data: { cryptocurrencies: [
      { symbol: "BTC", quotes: [{ symbol: "USD", long_liquidations_1h: 12, short_liquidations_1h: 8, total_liquidations_1h: 20, total_liquidations_4h: 80, total_liquidations_24h: 200 }] },
      { symbol: "ETH", quotes: [{ symbol: "USD", long_liquidations_1h: 5, short_liquidations_1h: 7, total_liquidations_1h: 12 }] }
    ]}
  });
  assert.equal(result.BTC.total1hUsd, 20);
  assert.equal(result.BTC.total24hUsd, 200);
  assert.equal(result.ETH.long1hUsd, 5);
  assert.equal(result.SOL, null);
});

test("Crypto.com book calculates spread and top-10 depth imbalance", () => {
  const result = normalizeCryptoBook({
    result: { data: [{
      bids: [["100", "2", "1"], ["99", "1", "1"]],
      asks: [["101", "1", "1"], ["102", "1", "1"]],
      t: 1760000000000
    }]}
  }, { symbol: "BTCUSD-PERP", inst_type: "PERPETUAL_SWAP", quote_ccy: "USD" });
  assert.equal(result.instrument, "BTCUSD-PERP");
  assert.ok(Math.abs(result.spreadPct - (1 / 100.5 * 100)) < 1e-8);
  assert.ok(result.depthImbalance > 0);
});

test("missing API keys degrade gracefully while public Crypto.com data remains available", async () => {
  const calls = [];
  const fakeFetch = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("get-instruments")) {
      return new Response(JSON.stringify({
        code: 0,
        result: { data: [
          { symbol: "BTCUSD-PERP", base_ccy: "BTC", quote_ccy: "USD", inst_type: "PERPETUAL_SWAP", tradable: true },
          { symbol: "ETHUSD-PERP", base_ccy: "ETH", quote_ccy: "USD", inst_type: "PERPETUAL_SWAP", tradable: true },
          { symbol: "SOLUSD-PERP", base_ccy: "SOL", quote_ccy: "USD", inst_type: "PERPETUAL_SWAP", tradable: true }
        ]}
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.includes("get-book")) {
      return new Response(JSON.stringify({
        code: 0,
        result: { data: [{ bids: [["100","2","1"]], asks: [["101","1","1"]] }] }
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error("Unexpected URL " + url);
  };
  const load = createMarketIntelligenceService(fakeFetch);
  const result = await load({});
  assert.equal(result.providers.coingecko.status, "NEEDS_API_KEY");
  assert.equal(result.providers.coinmarketcap.status, "NEEDS_API_KEY");
  assert.equal(result.providers.cryptoCom.status, "CONNECTED");
  assert.equal(result.symbols.BTCUSDT.cryptoCom.instrument, "BTCUSD-PERP");
  assert.equal(result.symbols.ETHUSDT.cryptoCom.depthImbalance > 0, true);
  assert.equal(calls.filter((url) => url.includes("get-book")).length, 3);
});
