const SYMBOLS = ["BTC", "ETH", "SOL"];
const ASSET_IDS = { BTC: "bitcoin", ETH: "ethereum", SOL: "solana" };
const CACHE_TTLS = {
  coingecko: 10 * 60 * 1000,
  coinmarketcap: 15 * 60 * 1000,
  cryptoInstruments: 24 * 60 * 60 * 1000,
  cryptoBooks: 60 * 1000
};
const caches = {
  coingecko: { value: null, expiresAt: 0, pending: null },
  coinmarketcap: { value: null, expiresAt: 0, pending: null },
  cryptoInstruments: { value: null, expiresAt: 0, pending: null },
  cryptoBooks: { value: null, expiresAt: 0, pending: null }
};

async function cached(slot, ttl, now, loader) {
  const item = caches[slot];
  if (item.value && now < item.expiresAt) return item.value;
  if (item.pending) return item.pending;
  item.pending = (async () => {
    const value = await loader();
    item.value = value;
    item.expiresAt = Date.now() + ttl;
    return value;
  })();
  try { return await item.pending; }
  finally { item.pending = null; }
}

async function fetchJson(fetchImpl, url, options = {}) {
  const response = await fetchImpl(url, {
    ...options,
    signal: options.signal || AbortSignal.timeout(12000)
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = payload?.status?.error_message || payload?.message || payload?.error?.message || "HTTP " + response.status;
    throw new Error(String(detail).slice(0, 180));
  }
  if (!payload || typeof payload !== "object") throw new Error("Veri sağlayıcısından geçersiz JSON yanıtı geldi.");
  return payload;
}

function numberOrNull(value) {
  const number = Number(value);
  return value !== null && value !== undefined && value !== "" && Number.isFinite(number) ? number : null;
}

function emptyAssets() {
  return Object.fromEntries(SYMBOLS.map((symbol) => [symbol, {
    coingecko: null,
    coinmarketcap: null,
    cryptoCom: null
  }]));
}

export function normalizeCoinGecko(payload) {
  const rows = Array.isArray(payload) ? payload : [];
  return Object.fromEntries(SYMBOLS.map((symbol) => {
    const row = rows.find((item) => String(item.symbol || "").toUpperCase() === symbol);
    return [symbol, row ? {
      priceUsd: numberOrNull(row.current_price),
      marketCapUsd: numberOrNull(row.market_cap),
      volume24hUsd: numberOrNull(row.total_volume),
      change24hPct: numberOrNull(row.price_change_percentage_24h),
      marketCapRank: numberOrNull(row.market_cap_rank),
      lastUpdated: row.last_updated || null
    } : null];
  }));
}

export function normalizeCmcDerivatives(payload, symbol) {
  const pairs = payload?.data?.market_pairs || [];
  const binance = pairs.find((pair) =>
    pair?.exchange?.exchange_slug === "binance" &&
    pair?.category === "perpetual" &&
    pair?.market_pair_quote?.symbol === "USDT"
  );
  const selected = binance || pairs.find((pair) =>
    pair?.category === "perpetual" && pair?.market_pair_quote?.symbol === "USDT"
  );
  if (!selected) return null;
  const report = selected.exchange_reported_quotes?.find((item) => item.convert_symbol === "USD")
    || selected.exchange_reported_quotes?.[0]
    || null;
  const quote = selected.quotes?.find((item) => item.symbol === "USD")
    || selected.quotes?.[0]
    || null;
  return {
    exchange: selected.exchange?.exchange_name || "Unknown",
    exchangeSlug: selected.exchange?.exchange_slug || null,
    isBinance: selected.exchange?.exchange_slug === "binance",
    marketPair: selected.market_pair_symbol || symbol + "/USDT",
    openInterest: numberOrNull(report?.open_interest ?? quote?.open_interest),
    fundingRate: numberOrNull(report?.funding_rate),
    indexPrice: numberOrNull(report?.index_price),
    indexBasis: numberOrNull(report?.index_basis),
    volume24hUsd: numberOrNull(report?.volume_24h_quote ?? quote?.volume_24h),
    priceUsd: numberOrNull(report?.price ?? quote?.price),
    lastUpdated: report?.last_updated || quote?.last_updated || null
  };
}

export function normalizeCmcLiquidations(payload) {
  const rows = payload?.data?.cryptocurrencies || [];
  return Object.fromEntries(SYMBOLS.map((symbol) => {
    const row = rows.find((item) => String(item.symbol || "").toUpperCase() === symbol);
    const quote = row?.quotes?.find((item) => item.symbol === "USD") || row?.quotes?.[0] || null;
    return [symbol, quote ? {
      long1hUsd: numberOrNull(quote.long_liquidations_1h),
      short1hUsd: numberOrNull(quote.short_liquidations_1h),
      total1hUsd: numberOrNull(quote.total_liquidations_1h),
      long4hUsd: numberOrNull(quote.long_liquidations_4h),
      short4hUsd: numberOrNull(quote.short_liquidations_4h),
      total4hUsd: numberOrNull(quote.total_liquidations_4h),
      long24hUsd: numberOrNull(quote.long_liquidations_24h),
      short24hUsd: numberOrNull(quote.short_liquidations_24h),
      total24hUsd: numberOrNull(quote.total_liquidations_24h),
      lastUpdated: quote.last_updated || null
    } : null];
  }));
}

function selectCryptoInstrument(instruments, base) {
  const candidates = (instruments || []).filter((item) =>
    String(item.base_ccy || "").toUpperCase() === base &&
    item.tradable !== false &&
    ["PERPETUAL_SWAP", "SPOT"].includes(String(item.inst_type || "").toUpperCase())
  );
  candidates.sort((a, b) => {
    const score = (item) =>
      (String(item.inst_type).toUpperCase() === "PERPETUAL_SWAP" ? 100 : 0) +
      (String(item.quote_ccy).toUpperCase() === "USDT" ? 10 : 0) +
      (String(item.quote_ccy).toUpperCase() === "USD" ? 5 : 0);
    return score(b) - score(a);
  });
  return candidates[0] || null;
}

export function normalizeCryptoBook(payload, instrument) {
  const data = payload?.result?.data?.[0] || payload?.result?.data || null;
  if (!data || !Array.isArray(data.bids) || !Array.isArray(data.asks)) return null;
  const bids = data.bids.slice(0, 10).map((row) => ({
    price: numberOrNull(row?.[0]), quantity: numberOrNull(row?.[1])
  })).filter((row) => row.price > 0 && row.quantity > 0);
  const asks = data.asks.slice(0, 10).map((row) => ({
    price: numberOrNull(row?.[0]), quantity: numberOrNull(row?.[1])
  })).filter((row) => row.price > 0 && row.quantity > 0);
  if (!bids.length || !asks.length) return null;
  const bestBid = Math.max(...bids.map((row) => row.price));
  const bestAsk = Math.min(...asks.map((row) => row.price));
  if (!(bestBid > 0) || !(bestAsk > bestBid)) return null;
  const bidNotional = bids.reduce((sum, row) => sum + row.price * row.quantity, 0);
  const askNotional = asks.reduce((sum, row) => sum + row.price * row.quantity, 0);
  const totalDepth = bidNotional + askNotional;
  return {
    instrument: instrument.symbol,
    instrumentType: instrument.inst_type,
    quoteCurrency: instrument.quote_ccy,
    bestBid,
    bestAsk,
    spreadPct: ((bestAsk - bestBid) / ((bestAsk + bestBid) / 2)) * 100,
    bidDepth10: bidNotional,
    askDepth10: askNotional,
    depthImbalance: totalDepth > 0 ? (bidNotional - askNotional) / totalDepth : null,
    publishedAt: numberOrNull(data.t) || Date.now()
  };
}

function providerResult(status, fields = {}) {
  return { status, ...fields };
}

export function createMarketIntelligenceService(fetchImpl = fetch) {
  return async function loadMarketIntelligence(env) {
    const assets = emptyAssets();
    const providers = {
      coingecko: providerResult(env.COINGECKO_DEMO_API_KEY ? "LOADING" : "NEEDS_API_KEY"),
      coinmarketcap: providerResult(env.COINMARKETCAP_API_KEY ? "LOADING" : "NEEDS_API_KEY"),
      cryptoCom: providerResult("LOADING")
    };

    const tasks = [];

    if (env.COINGECKO_DEMO_API_KEY) {
      tasks.push(cached("coingecko", CACHE_TTLS.coingecko, Date.now(), async () => {
        const url = new URL("https://api.coingecko.com/api/v3/coins/markets");
        url.searchParams.set("vs_currency", "usd");
        url.searchParams.set("ids", Object.values(ASSET_IDS).join(","));
        url.searchParams.set("price_change_percentage", "24h");
        return fetchJson(fetchImpl, url.toString(), {
          headers: { "x-cg-demo-api-key": env.COINGECKO_DEMO_API_KEY }
        });
      }).then((payload) => {
        const normalized = normalizeCoinGecko(payload);
        for (const symbol of SYMBOLS) assets[symbol].coingecko = normalized[symbol];
        providers.coingecko = providerResult("CONNECTED", {
          cacheSeconds: CACHE_TTLS.coingecko / 1000,
          lastFetchedAt: new Date().toISOString()
        });
      }).catch((error) => {
        providers.coingecko = providerResult("ERROR", { message: error.message });
      }));
    }

    if (env.COINMARKETCAP_API_KEY) {
      tasks.push((async () => {
        const headers = { "X-CMC_PRO_API_KEY": env.COINMARKETCAP_API_KEY };
        const derivativesJobs = SYMBOLS.map(async (symbol) => {
          const url = new URL("https://pro-api.coinmarketcap.com/v5/cryptocurrency/derivatives/market-pairs/list/latest");
          url.searchParams.set("crypto_symbol", symbol);
          url.searchParams.set("category", "perpetual");
          url.searchParams.set("matched_symbol", "USDT");
          url.searchParams.set("center_type", "cex");
          url.searchParams.set("sort", "volume_24h_strict");
          url.searchParams.set("limit", "100");
          return [symbol, await fetchJson(fetchImpl, url.toString(), { headers })];
        });
        const liquidationsUrl = new URL("https://pro-api.coinmarketcap.com/v5/derivatives/liquidations/cryptocurrency/list/latest");
        liquidationsUrl.searchParams.set("symbol", SYMBOLS.join(","));
        liquidationsUrl.searchParams.set("convert", "USD");

        const [derivatives, liquidationPayload] = await Promise.all([
          Promise.all(derivativesJobs),
          fetchJson(fetchImpl, liquidationsUrl.toString(), { headers })
        ]);
        const liquidations = normalizeCmcLiquidations(liquidationPayload);
        for (const [symbol, payload] of derivatives) {
          assets[symbol].coinmarketcap = {
            derivatives: normalizeCmcDerivatives(payload, symbol),
            liquidations: liquidations[symbol]
          };
        }
        providers.coinmarketcap = providerResult("CONNECTED", {
          cacheMinutes: CACHE_TTLS.coinmarketcap / 60000,
          lastFetchedAt: new Date().toISOString(),
          estimatedCreditsPerRefresh: 4
        });
      })().catch((error) => {
        providers.coinmarketcap = providerResult("ERROR", { message: error.message });
      }));
    }

    tasks.push((async () => {
      const instruments = await cached("cryptoInstruments", CACHE_TTLS.cryptoInstruments, Date.now(), async () => {
        const payload = await fetchJson(fetchImpl, "https://api.crypto.com/exchange/v1/public/get-instruments");
        if (Number(payload.code) !== 0) throw new Error(payload.message || "Crypto.com instruments API error.");
        return payload.result?.data || [];
      });

      const books = await cached("cryptoBooks", CACHE_TTLS.cryptoBooks, Date.now(), async () => {
        const jobs = SYMBOLS.map(async (symbol) => {
          const instrument = selectCryptoInstrument(instruments, symbol);
          if (!instrument) return [symbol, null];
          const url = new URL("https://api.crypto.com/exchange/v1/public/get-book");
          url.searchParams.set("instrument_name", instrument.symbol);
          url.searchParams.set("depth", "10");
          const payload = await fetchJson(fetchImpl, url.toString());
          if (Number(payload.code) !== 0) throw new Error(payload.message || "Crypto.com order book API error.");
          return [symbol, normalizeCryptoBook(payload, instrument)];
        });
        return Object.fromEntries(await Promise.all(jobs));
      });
      for (const symbol of SYMBOLS) assets[symbol].cryptoCom = books[symbol] || null;
      const available = SYMBOLS.filter((symbol) => assets[symbol].cryptoCom).length;
      providers.cryptoCom = providerResult(available ? "CONNECTED" : "NO_MATCHING_MARKETS", {
        availableSymbols: available,
        cacheSeconds: CACHE_TTLS.cryptoBooks / 1000,
        lastFetchedAt: new Date().toISOString()
      });
    })().catch((error) => {
      providers.cryptoCom = providerResult("ERROR", { message: error.message });
    }));

    await Promise.all(tasks);
    return {
      mode: "PUBLIC_MARKET_INTELLIGENCE",
      generatedAt: new Date().toISOString(),
      refreshPolicy: {
        coingeckoMinutes: CACHE_TTLS.coingecko / 60000,
        coinmarketcapMinutes: CACHE_TTLS.coinmarketcap / 60000,
        cryptoComSeconds: CACHE_TTLS.cryptoBooks / 1000
      },
      providers,
      symbols: Object.fromEntries(SYMBOLS.map((symbol) => [
        symbol + "USDT",
        assets[symbol]
      ]))
    };
  };
}

export const loadMarketIntelligence = createMarketIntelligenceService();
