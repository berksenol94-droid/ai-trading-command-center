import { createHmac, timingSafeEqual } from "node:crypto";

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS paper_state (
  id SMALLINT PRIMARY KEY CHECK (id = 1),
  state JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS paper_events (
  id BIGSERIAL PRIMARY KEY,
  event_id TEXT NOT NULL UNIQUE,
  event_type TEXT NOT NULL,
  symbol TEXT,
  payload JSONB NOT NULL,
  occurred_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS paper_events_created_at_idx ON paper_events (created_at DESC);
CREATE TABLE IF NOT EXISTS market_candles (
  symbol TEXT NOT NULL,
  timeframe TEXT NOT NULL,
  open_time BIGINT NOT NULL,
  close_time BIGINT NOT NULL,
  open NUMERIC NOT NULL,
  high NUMERIC NOT NULL,
  low NUMERIC NOT NULL,
  close NUMERIC NOT NULL,
  volume NUMERIC NOT NULL,
  source TEXT NOT NULL DEFAULT 'BINANCE_SPOT',
  stored_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (symbol, timeframe, open_time),
  CHECK (high >= low AND open > 0 AND high > 0 AND low > 0 AND close > 0 AND volume >= 0)
);
CREATE INDEX IF NOT EXISTS market_candles_close_time_idx ON market_candles (symbol, timeframe, close_time);
CREATE TABLE IF NOT EXISTS futures_market_candles (
  symbol TEXT NOT NULL,
  timeframe TEXT NOT NULL,
  open_time BIGINT NOT NULL,
  close_time BIGINT NOT NULL,
  open NUMERIC NOT NULL,
  high NUMERIC NOT NULL,
  low NUMERIC NOT NULL,
  close NUMERIC NOT NULL,
  volume NUMERIC NOT NULL,
  quote_volume NUMERIC NOT NULL,
  trade_count INTEGER NOT NULL,
  taker_buy_base_volume NUMERIC NOT NULL,
  taker_buy_quote_volume NUMERIC NOT NULL,
  source TEXT NOT NULL DEFAULT 'BINANCE_USDM_FUTURES',
  stored_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (symbol, timeframe, open_time),
  CHECK (high >= low AND open > 0 AND high > 0 AND low > 0 AND close > 0 AND volume >= 0 AND quote_volume >= 0 AND trade_count >= 0 AND taker_buy_base_volume >= 0 AND taker_buy_quote_volume >= 0)
);
CREATE INDEX IF NOT EXISTS futures_market_candles_close_time_idx ON futures_market_candles (symbol, timeframe, close_time);
CREATE TABLE IF NOT EXISTS futures_mark_price_candles (
  symbol TEXT NOT NULL,
  timeframe TEXT NOT NULL,
  open_time BIGINT NOT NULL,
  close_time BIGINT NOT NULL,
  open NUMERIC NOT NULL,
  high NUMERIC NOT NULL,
  low NUMERIC NOT NULL,
  close NUMERIC NOT NULL,
  source TEXT NOT NULL DEFAULT 'BINANCE_USDM_MARK_PRICE',
  stored_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (symbol, timeframe, open_time),
  CHECK (high >= low AND open > 0 AND high > 0 AND low > 0 AND close > 0)
);
CREATE INDEX IF NOT EXISTS futures_mark_price_candles_close_time_idx ON futures_mark_price_candles (symbol, timeframe, close_time);
CREATE TABLE IF NOT EXISTS futures_funding_rates (
  symbol TEXT NOT NULL,
  funding_time BIGINT NOT NULL,
  funding_rate NUMERIC NOT NULL,
  mark_price NUMERIC NOT NULL,
  source TEXT NOT NULL DEFAULT 'BINANCE_USDM_FUTURES',
  stored_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (symbol, funding_time),
  CHECK (mark_price > 0)
);
CREATE TABLE IF NOT EXISTS futures_mark_prices (
  symbol TEXT NOT NULL,
  observed_at BIGINT NOT NULL,
  mark_price NUMERIC NOT NULL,
  index_price NUMERIC NOT NULL,
  last_funding_rate NUMERIC NOT NULL,
  next_funding_time BIGINT NOT NULL,
  source TEXT NOT NULL DEFAULT 'BINANCE_USDM_FUTURES',
  stored_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (symbol, observed_at),
  CHECK (mark_price > 0 AND index_price > 0)
);
`;

function normalizeEventTimestamp(event) {
  const candidate = typeof event?.at === "string" && Number.isFinite(Date.parse(event.at))
    ? Date.parse(event.at)
    : (Number.isFinite(event?.timestamp) ? event.timestamp : NaN);
  if (!Number.isFinite(candidate)) return null;
  const date = new Date(candidate);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function safeEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string" || !left || !right) return false;
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createPaperSession(secret, now = Date.now()) {
  const expiresAt = Math.floor(now / 1000) + 8 * 60 * 60;
  const payload = String(expiresAt);
  const signature = createHmac("sha256", secret).update("paper:" + payload).digest("hex");
  return { value: payload + "." + signature, maxAge: 8 * 60 * 60 };
}

export function isValidPaperSession(value, secret, now = Date.now()) {
  if (typeof value !== "string" || !secret) return false;
  const [expiresAt, signature, extra] = value.split(".");
  if (!expiresAt || !signature || extra !== undefined || !/^\d+$/.test(expiresAt)) return false;
  const expiry = Number(expiresAt);
  if (!Number.isSafeInteger(expiry) || expiry <= Math.floor(now / 1000)) return false;
  const expected = createHmac("sha256", secret).update("paper:" + expiresAt).digest("hex");
  return safeEqual(signature, expected);
}

export function getPaperSessionCookie(cookieHeader, isProduction = false) {
  if (typeof cookieHeader !== "string") return "";
  const name = isProduction ? "__Secure-paper_session=" : "paper_session=";
  const pair = cookieHeader.split(";").map((part) => part.trim()).find((part) => part.startsWith(name));
  if (!pair) return "";
  try { return decodeURIComponent(pair.slice(pair.indexOf("=") + 1)); }
  catch { return ""; }
}

export function createPaperStore(db) {
  if (!db || typeof db.query !== "function") throw new Error("A PostgreSQL-compatible query client is required.");
  let schemaPromise;
  async function ensureSchema() {
    if (!schemaPromise) {
      schemaPromise = db.query(SCHEMA_SQL).catch((error) => {
        schemaPromise = null;
        throw error;
      });
    }
    return schemaPromise;
  }
  return {
    async initialize() { await ensureSchema(); return true; },
    async getState() {
      await ensureSchema();
      const result = await db.query("SELECT state, updated_at FROM paper_state WHERE id = 1");
      return result.rows?.[0] || null;
    },
    async saveState(state) {
      if (!state || typeof state !== "object" || Array.isArray(state) || state.mode !== "PAPER_ONLY") {
        throw new Error("Only a valid PAPER_ONLY state can be persisted.");
      }
      await ensureSchema();
      const result = await db.query(
        "INSERT INTO paper_state (id, state, updated_at) VALUES (1, $1::jsonb, NOW()) ON CONFLICT (id) DO UPDATE SET state = EXCLUDED.state, updated_at = NOW() RETURNING state, updated_at",
        [JSON.stringify(state)]
      );
      return result.rows?.[0] || null;
    },
    async saveSnapshot(state) {
      if (!state || typeof state !== "object" || Array.isArray(state) || state.mode !== "PAPER_ONLY") {
        throw new Error("Only a valid PAPER_ONLY state can be persisted.");
      }
      if (!Array.isArray(state.events)) throw new Error("Events must be an array.");
      await ensureSchema();
      const ownsClient = typeof db.connect === "function";
      const client = ownsClient ? await db.connect() : db;
      try {
        await client.query("BEGIN");
        const saved = await client.query(
          "INSERT INTO paper_state (id, state, updated_at) VALUES (1, $1::jsonb, NOW()) ON CONFLICT (id) DO UPDATE SET state = EXCLUDED.state, updated_at = NOW() RETURNING state, updated_at",
          [JSON.stringify(state)]
        );
        for (const event of state.events.slice(-500)) {
          if (!event || typeof event.id !== "string" || !event.id || typeof event.type !== "string") continue;
          await client.query(
            "INSERT INTO paper_events (event_id, event_type, symbol, payload, occurred_at) VALUES ($1, $2, $3, $4::jsonb, $5) ON CONFLICT (event_id) DO NOTHING",
            [event.id, event.type, typeof event.symbol === "string" ? event.symbol : null, JSON.stringify(event), normalizeEventTimestamp(event)]
          );
        }
        await client.query("COMMIT");
        return saved.rows?.[0] || null;
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch {}
        throw error;
      } finally {
        if (ownsClient) client.release();
      }
    },
    async saveMarketCandles(candles) {
      if (!Array.isArray(candles)) throw new Error("Market candles must be an array.");
      const batch = candles.slice(-100);
      const rows = batch.map((candle) => {
        const values = [
          candle?.symbol, candle?.timeframe, candle?.openTime, candle?.closeTime,
          candle?.open, candle?.high, candle?.low, candle?.close, candle?.volume,
          candle?.source || "BINANCE_SPOT"
        ];
        const [symbol, timeframe, openTime, closeTime, open, high, low, close, volume, source] = values;
        if (typeof symbol !== "string" || !/^[A-Z0-9]{3,20}$/.test(symbol) ||
            timeframe !== "5m" || ![openTime, closeTime, open, high, low, close, volume].every(Number.isFinite) ||
            openTime < 0 || openTime % 300000 !== 0 || closeTime !== openTime + 299999 ||
            [open, high, low, close].some((price) => price <= 0) ||
            high < low || volume < 0 || source !== "BINANCE_SPOT") {
          throw new Error("Invalid Binance Spot candle; refusing to persist.");
        }
        return values;
      });
      if (!rows.length) return 0;
      await ensureSchema();
      const ownsClient = typeof db.connect === "function";
      const client = ownsClient ? await db.connect() : db;
      let inserted = 0;
      try {
        await client.query("BEGIN");
        for (const values of rows) {
          const result = await client.query(
            "INSERT INTO market_candles (symbol, timeframe, open_time, close_time, open, high, low, close, volume, source) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT (symbol, timeframe, open_time) DO NOTHING",
            values
          );
          inserted += result.rowCount || 0;
        }
        await client.query("COMMIT");
        return inserted;
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch {}
        throw error;
      } finally {
        if (ownsClient) client.release();
      }
    },
    async getMarketCandles({ symbol, fromTime, toTime, limit = 5000 } = {}) {
      if (typeof symbol !== "string" || !/^[A-Z0-9]{3,20}$/.test(symbol) ||
          !Number.isSafeInteger(fromTime) || !Number.isSafeInteger(toTime) ||
          fromTime < 0 || toTime <= fromTime ||
          !Number.isSafeInteger(limit) || limit < 1 || limit > 5000) {
        throw new Error("Invalid market candle query.");
      }
      await ensureSchema();
      const result = await db.query(
        "SELECT symbol, timeframe, open_time, close_time, open, high, low, close, volume, source FROM market_candles WHERE symbol = $1 AND timeframe = '5m' AND open_time >= $2 AND open_time <= $3 ORDER BY open_time ASC LIMIT $4",
        [symbol, fromTime, toTime, limit]
      );
      return (result.rows || []).map((row) => ({
        symbol: row.symbol,
        timeframe: row.timeframe,
        openTime: Number(row.open_time),
        closeTime: Number(row.close_time),
        open: Number(row.open),
        high: Number(row.high),
        low: Number(row.low),
        close: Number(row.close),
        volume: Number(row.volume),
        source: row.source
      }));
    },
    async saveFuturesMarketBatch({ candles = [], markCandles = [], fundingRates = [], markPrices = [] } = {}) {
      if (!Array.isArray(candles) || !Array.isArray(markCandles) || !Array.isArray(fundingRates) || !Array.isArray(markPrices) ||
          candles.length > 1000 || markCandles.length > 1000 || fundingRates.length > 1000 || markPrices.length > 1000) {
        throw new Error("Invalid or oversized Futures market batch.");
      }
      const allowedSymbols = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "WIFUSDT"];
      const candleRows = candles.map((item) => {
        const values = [
          item?.symbol, item?.timeframe, item?.openTime, item?.closeTime,
          item?.open, item?.high, item?.low, item?.close, item?.volume,
          item?.quoteVolume, item?.tradeCount, item?.takerBuyBaseVolume,
          item?.takerBuyQuoteVolume, item?.source
        ];
        const [symbol, timeframe, openTime, closeTime, open, high, low, close,
          volume, quoteVolume, tradeCount, takerBuyBaseVolume, takerBuyQuoteVolume, source] = values;
        if (!allowedSymbols.includes(symbol) || timeframe !== "5m" ||
            ![openTime, closeTime, open, high, low, close, volume, quoteVolume,
              tradeCount, takerBuyBaseVolume, takerBuyQuoteVolume].every(Number.isFinite) ||
            openTime < 0 || openTime % 300000 !== 0 || closeTime !== openTime + 299999 ||
            [open, high, low, close].some((price) => price <= 0) ||
            high < Math.max(open, close, low) || low > Math.min(open, close, high) ||
            volume < 0 || quoteVolume < 0 || !Number.isInteger(tradeCount) || tradeCount < 0 ||
            takerBuyBaseVolume < 0 || takerBuyBaseVolume > volume ||
            takerBuyQuoteVolume < 0 || takerBuyQuoteVolume > quoteVolume ||
            source !== "BINANCE_USDM_FUTURES") {
          throw new Error("Invalid Binance USD-M Futures candle; refusing to persist.");
        }
        return values;
      });
      const markCandleRows = markCandles.map((item) => {
        const values = [item?.symbol, item?.timeframe, item?.openTime, item?.closeTime,
          item?.open, item?.high, item?.low, item?.close, item?.source];
        const [symbol, timeframe, openTime, closeTime, open, high, low, close, source] = values;
        if (!allowedSymbols.includes(symbol) || timeframe !== "5m" ||
            ![openTime, closeTime, open, high, low, close].every(Number.isFinite) ||
            openTime < 0 || openTime % 300000 !== 0 || closeTime !== openTime + 299999 ||
            [open, high, low, close].some((price) => price <= 0) ||
            high < Math.max(open, close, low) || low > Math.min(open, close, high) ||
            source !== "BINANCE_USDM_MARK_PRICE") {
          throw new Error("Invalid Binance USD-M Futures mark-price candle; refusing to persist.");
        }
        return values;
      });
      const fundingRows = fundingRates.map((item) => {
        const values = [item?.symbol, item?.fundingTime, item?.fundingRate, item?.markPrice, item?.source];
        const [symbol, fundingTime, fundingRate, markPrice, source] = values;
        if (!allowedSymbols.includes(symbol) || ![fundingTime, fundingRate, markPrice].every(Number.isFinite) ||
            fundingTime < 0 || Math.abs(fundingRate) > 0.05 || markPrice <= 0 ||
            source !== "BINANCE_USDM_FUTURES") {
          throw new Error("Invalid Binance USD-M Futures funding record; refusing to persist.");
        }
        return values;
      });
      const markRows = markPrices.map((item) => {
        const values = [item?.symbol, item?.observedAt, item?.markPrice, item?.indexPrice,
          item?.lastFundingRate, item?.nextFundingTime, item?.source];
        const [symbol, observedAt, markPrice, indexPrice, lastFundingRate, nextFundingTime, source] = values;
        if (!allowedSymbols.includes(symbol) ||
            ![observedAt, markPrice, indexPrice, lastFundingRate, nextFundingTime].every(Number.isFinite) ||
            observedAt < 0 || markPrice <= 0 || indexPrice <= 0 || nextFundingTime < 0 ||
            Math.abs(lastFundingRate) > 0.05 || source !== "BINANCE_USDM_FUTURES") {
          throw new Error("Invalid Binance USD-M Futures mark price; refusing to persist.");
        }
        return values;
      });
      if (!candleRows.length && !markCandleRows.length && !fundingRows.length && !markRows.length) return 0;
      await ensureSchema();
      const ownsClient = typeof db.connect === "function";
      const client = ownsClient ? await db.connect() : db;
      let inserted = 0;
      try {
        await client.query("BEGIN");
        const insertMany = async (table, columns, rows, conflictColumns) => {
          if (!rows.length) return;
          const values = [];
          const placeholders = rows.map((row) => {
            const slots = row.map((value) => {
              values.push(value);
              return "$" + values.length;
            });
            return "(" + slots.join(",") + ")";
          });
          const result = await client.query(
            "INSERT INTO " + table + " (" + columns + ") VALUES " + placeholders.join(",") +
            " ON CONFLICT (" + conflictColumns + ") DO NOTHING",
            values
          );
          inserted += result.rowCount || 0;
        };
        await insertMany("futures_market_candles",
          "symbol,timeframe,open_time,close_time,open,high,low,close,volume,quote_volume,trade_count,taker_buy_base_volume,taker_buy_quote_volume,source",
          candleRows, "symbol,timeframe,open_time");
        await insertMany("futures_mark_price_candles",
          "symbol,timeframe,open_time,close_time,open,high,low,close,source",
          markCandleRows, "symbol,timeframe,open_time");
        await insertMany("futures_funding_rates",
          "symbol,funding_time,funding_rate,mark_price,source",
          fundingRows, "symbol,funding_time");
        await insertMany("futures_mark_prices",
          "symbol,observed_at,mark_price,index_price,last_funding_rate,next_funding_time,source",
          markRows, "symbol,observed_at");
        await client.query("COMMIT");
        return inserted;
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch {}
        throw error;
      } finally {
        if (ownsClient) client.release();
      }
    },
    async getFuturesHistoryCoverage({ symbol, fromTime, toTime } = {}) {
      if (!["BTCUSDT", "ETHUSDT", "SOLUSDT", "WIFUSDT"].includes(symbol) ||
          !Number.isSafeInteger(fromTime) || !Number.isSafeInteger(toTime) ||
          fromTime < 0 || toTime <= fromTime) {
        throw new Error("Invalid Futures history coverage query.");
      }
      await ensureSchema();
      const result = await db.query(
        "SELECT " +
        "(SELECT COUNT(*) FROM futures_market_candles WHERE symbol=$1 AND timeframe='5m' AND open_time >= $2 AND open_time <= $3) AS contract_count, " +
        "(SELECT COUNT(*) FROM futures_mark_price_candles WHERE symbol=$1 AND timeframe='5m' AND open_time >= $2 AND open_time <= $3) AS mark_count, " +
        "(SELECT COUNT(*) FROM futures_funding_rates WHERE symbol=$1 AND funding_time >= $2 AND funding_time <= $3) AS funding_count",
        [symbol, fromTime, toTime]
      );
      const row = result.rows?.[0] || {};
      return {
        contractCandles: Number(row.contract_count || 0),
        markPriceCandles: Number(row.mark_count || 0),
        fundingRecords: Number(row.funding_count || 0)
      };
    },
    async getFuturesCandles({ symbol, fromTime, toTime, limit = 5000 } = {}) {
      if (!["BTCUSDT", "ETHUSDT", "SOLUSDT", "WIFUSDT"].includes(symbol) ||
          !Number.isSafeInteger(fromTime) || !Number.isSafeInteger(toTime) ||
          fromTime < 0 || toTime <= fromTime ||
          !Number.isSafeInteger(limit) || limit < 1 || limit > 5000) {
        throw new Error("Invalid Futures candle query.");
      }
      await ensureSchema();
      const result = await db.query(
        "SELECT symbol,timeframe,open_time,close_time,open,high,low,close,volume,quote_volume,trade_count,taker_buy_base_volume,taker_buy_quote_volume,source FROM futures_market_candles WHERE symbol=$1 AND timeframe='5m' AND open_time >= $2 AND open_time <= $3 ORDER BY open_time ASC LIMIT $4",
        [symbol, fromTime, toTime, limit]
      );
      return (result.rows || []).map((row) => ({
        symbol: row.symbol, timeframe: row.timeframe,
        openTime: Number(row.open_time), closeTime: Number(row.close_time),
        open: Number(row.open), high: Number(row.high), low: Number(row.low),
        close: Number(row.close), volume: Number(row.volume),
        quoteVolume: Number(row.quote_volume), tradeCount: Number(row.trade_count),
        takerBuyBaseVolume: Number(row.taker_buy_base_volume),
        takerBuyQuoteVolume: Number(row.taker_buy_quote_volume), source: row.source
      }));
    },
    async getFuturesMarkCandles({ symbol, fromTime, toTime, limit = 5000 } = {}) {
      if (!["BTCUSDT", "ETHUSDT", "SOLUSDT", "WIFUSDT"].includes(symbol) ||
          !Number.isSafeInteger(fromTime) || !Number.isSafeInteger(toTime) ||
          fromTime < 0 || toTime <= fromTime ||
          !Number.isSafeInteger(limit) || limit < 1 || limit > 5000) {
        throw new Error("Invalid Futures mark candle query.");
      }
      await ensureSchema();
      const result = await db.query(
        "SELECT symbol,timeframe,open_time,close_time,open,high,low,close,source FROM futures_mark_price_candles WHERE symbol=$1 AND timeframe='5m' AND open_time >= $2 AND open_time <= $3 ORDER BY open_time ASC LIMIT $4",
        [symbol, fromTime, toTime, limit]
      );
      return (result.rows || []).map((row) => ({
        symbol: row.symbol, timeframe: row.timeframe,
        openTime: Number(row.open_time), closeTime: Number(row.close_time),
        open: Number(row.open), high: Number(row.high), low: Number(row.low),
        close: Number(row.close), source: row.source
      }));
    },
    async getFuturesFundingRates({ symbol, fromTime, toTime, limit = 1000 } = {}) {
      if (!["BTCUSDT", "ETHUSDT", "SOLUSDT", "WIFUSDT"].includes(symbol) ||
          !Number.isSafeInteger(fromTime) || !Number.isSafeInteger(toTime) ||
          fromTime < 0 || toTime <= fromTime ||
          !Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
        throw new Error("Invalid Futures funding query.");
      }
      await ensureSchema();
      const result = await db.query(
        "SELECT symbol,funding_time,funding_rate,mark_price,source FROM futures_funding_rates WHERE symbol=$1 AND funding_time >= $2 AND funding_time <= $3 ORDER BY funding_time ASC LIMIT $4",
        [symbol, fromTime, toTime, limit]
      );
      return (result.rows || []).map((row) => ({
        symbol: row.symbol, fundingTime: Number(row.funding_time),
        fundingRate: Number(row.funding_rate), markPrice: Number(row.mark_price),
        source: row.source
      }));
    },
    async getLatestFuturesMarkPrices() {
      await ensureSchema();
      const result = await db.query(
        "SELECT DISTINCT ON (symbol) symbol,observed_at,mark_price,index_price,last_funding_rate,next_funding_time,source FROM futures_mark_prices ORDER BY symbol,observed_at DESC"
      );
      return (result.rows || []).map((row) => ({
        symbol: row.symbol, observedAt: Number(row.observed_at),
        markPrice: Number(row.mark_price), indexPrice: Number(row.index_price),
        lastFundingRate: Number(row.last_funding_rate),
        nextFundingTime: Number(row.next_funding_time), source: row.source
      }));
    },
    async appendEvents(events) {
      if (!Array.isArray(events)) throw new Error("Events must be an array.");
      await ensureSchema();
      let inserted = 0;
      for (const event of events.slice(-500)) {
        if (!event || typeof event.id !== "string" || !event.id || typeof event.type !== "string") continue;
        const result = await db.query(
          "INSERT INTO paper_events (event_id, event_type, symbol, payload, occurred_at) VALUES ($1, $2, $3, $4::jsonb, $5) ON CONFLICT (event_id) DO NOTHING",
          [event.id, event.type, typeof event.symbol === "string" ? event.symbol : null, JSON.stringify(event), normalizeEventTimestamp(event)]
        );
        inserted += result.rowCount || 0;
      }
      return inserted;
    }
  };
}

let poolPromise;
export async function getConfiguredPaperStore(env = process.env) {
  if (!env.DATABASE_URL) return null;
  if (!poolPromise) {
    poolPromise = import("pg").then(({ Pool }) => {
      const pool = new Pool({
        connectionString: env.DATABASE_URL,
        ssl: env.PGSSLMODE === "disable" ? false : { rejectUnauthorized: false },
        max: 5,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 8000
      });
      return createPaperStore(pool);
    }).catch((error) => {
      poolPromise = null;
      throw error;
    });
  }
  return poolPromise;
}
