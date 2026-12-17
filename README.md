# AI Trading Command Center

Futures-first crypto market analysis and virtual trading research dashboard. All trading remains PAPER_ONLY; no exchange order endpoint is implemented.

## Operating model

- Target market: Binance USDⓈ-M Futures public market data (USDT perpetual symbols).
- Execution: virtual paper simulation only. No real order placement, transfer or withdrawal is implemented.
- Position direction: LONG and SHORT.
- Default virtual starting balance: 100 USDT.
- Default risk budget: 0.5% of current virtual equity per position.
- Daily loss lock target: 1.5% of session-start virtual equity.
- Default leverage for the isolated-margin risk helper: 5x; the simulator must enforce a configurable leverage ceiling.
- Futures position sizing uses stop-risk, available virtual margin and leverage caps.
- Estimated liquidation price uses configurable maintenance-margin and liquidation-fee assumptions. It is an estimate, not an exchange-guaranteed liquidation price or tier schedule.
- Paper automation starts OFF and requires an explicit dashboard action.
- Public Futures market data does not require exchange API credentials.

## Free data and optional services

Required:
- Binance USDⓈ-M Futures public REST endpoints (no API key for public candles, mark price and funding history).
- Node.js 22+, npm, browser localStorage.

Optional:
- Gemini API key for AI commentary. Availability, quota and billing depend on Google's current account terms; the core scanner does not depend on it.
- CoinGecko Demo and CoinMarketCap API keys are optional contextual feeds; they are not required for Futures public data or virtual trading.
- Crypto.com public order book is secondary venue context only, never Binance execution depth.

Private account credentials are not required for public Futures market data or paper simulation. Do not configure trade-enabled API credentials.

## Market analysis

- BTCUSDT, ETHUSDT, SOLUSDT and WIFUSDT watchlist.
- Closed 5m, 15m, 1h, 4h and 1d candles.
- EMA 20/50, RSI 14, MACD, ATR 14, VWAP and pivot references.
- Deterministic multi-timeframe technical signal radar. Futures simulations can evaluate LONG and SHORT decisions; AI commentary cannot override deterministic risk controls.
- Missing/invalid required indicators fail closed to WAIT.
- AI commentary is descriptive only and cannot authorize a trade or override deterministic risk controls.

## Virtual trading ledger

- Paper state is stored in this browser's localStorage. It is not synchronized across devices and is not durable server-side storage.
- Futures positions use virtual isolated margin; LONG and SHORT are supported by the research/backtest engine.
- Position sizing is constrained by stop-risk budget, virtual available margin and a configurable leverage ceiling.
- Futures paper entries must account for simulated taker/maker fees, spread, slippage, funding settlements and estimated liquidation.
- Fees and adverse slippage are deducted at simulated entry and exit.
- Stop/target conflicts within one candle use conservative stop-first handling.
- TP1 sells half and moves the remaining stop to entry; TP2 closes the remainder.
- The browser must remain open for the 30-second market refresh loop. This is not a 24/7 service.
- Paper ledger v2 uses a new localStorage key; previous Spot-era paper state is not imported.

## Historical validation

- Historical validation must use Binance USDⓈ-M Futures 5m candles and funding records, with virtual USDT balance and both LONG/SHORT.
- `src/strategy/futuresBacktest.js` exposes a strict Futures-only backtest requiring separate contract OHLC, mark-price OHLC and funding histories.
- `src/strategy/storedFuturesWalkForward.js` exposes chronological out-of-sample Futures folds (15-day warm-up and three 30-day test windows by default), with at least 99.5% contract/mark candle coverage, aligned timestamps and at least one funding settlement per fold.
- Data quality: duplicate rows are removed; missing 5m bars and coverage are reported; the run fails closed below 99.5% coverage.
- Signal at completed candle close; historical entry no earlier than the next 5m candle open.
- Reports include return, drawdown, win rate, profit factor, trades, symbol, side, market-regime attribution and a fee/slippage-adjusted equal-weight buy-and-hold benchmark.
- No 95% win rate or profitability is promised. Promote a strategy only after sufficiently large, unseen out-of-sample samples show positive after-cost expectancy and acceptable drawdown.

### Important limitations

- Historical order-book snapshots are not backfilled. Spread and slippage remain explicit conservative proxies in historical tests.
- The isolated liquidation helper uses configurable maintenance-margin assumptions; it is not yet a full Binance risk-bracket/maintenance-margin tier emulator.
- Historical order-book snapshots and exact fills are not reconstructed. Spread/slippage remain conservative proxies; the simulator uses historical mark-price OHLC for liquidation checks and historical funding settlements for carrying costs.
- The browser-forward observation log is local and records only while the dashboard is open.
- Public market data can be rate-limited or region-restricted. A failed or incomplete feed must not be treated as a valid test.
- A backtest is a simulation, not a prediction of future results.

## Run locally

1. Install Node.js 22 or newer.
2. Clone this private repository.
3. Run `npm install`.
4. Copy `.env.example` to `.env` only if optional server-side services are needed.
5. Run `npm run dev`.
6. Open `http://localhost:5173`.

Core validation:
- `npm test`
- `npm run build`

Optional infrastructure checks:
- `npx wrangler deploy --dry-run`
- `docker build -t ai-trading-command-center .`

## Safety

- No real orders, transfers or withdrawals. Leverage is simulated only.
- Never commit credentials or paste them into source code, GitHub or chat.
- The optional account-view adapter is not used by paper simulation; private account credentials are not required.
- Never treat AI confidence as a calibrated probability.
- Keep paper trading separate from real funds.

## Optional durable paper storage

- PostgreSQL persistence is optional and disabled unless both `DATABASE_URL` and `PAPER_STORE_ACCESS_TOKEN` are configured on the server.
- The paper API is protected by a same-origin login exchange and an eight-hour HttpOnly, SameSite=Strict cookie. The access token is never stored in browser localStorage.
- `POST /api/paper/session` establishes the session; `GET /api/paper/state` reads the single-user paper ledger; `PUT /api/paper/state` saves a PAPER_ONLY snapshot and idempotently appends event records.
- Authenticated Futures history endpoints: `/api/paper/futures/candles`, `/api/paper/futures/mark-candles`, `/api/paper/futures/funding` and `/api/paper/futures/mark-prices`.
- The server creates dedicated `futures_market_candles`, `futures_mark_price_candles`, `futures_funding_rates` and `futures_mark_prices` tables. The opt-in collector requires `FUTURES_MARKET_COLLECTOR_ENABLED=true` and `DATABASE_URL`; on startup it backfills `FUTURES_MARKET_BACKFILL_DAYS` (default 105) of Binance USDⓈ-M Futures contract candles, mark-price candles and funding settlements, and requires at least 99.5% closed-candle coverage before accepting the backfill. It then stores new closed 5m candles, funding settlements and mark-price snapshots for BTC/ETH/SOL/WIF. It runs only while the Node service is alive and never places orders.
- `src/strategy/futuresRisk.js` provides isolated-margin sizing, configurable liquidation-price estimates and a daily-loss guard. Liquidation maintenance-margin assumptions are configurable estimates, not Binance tier-exact values.
- `src/FuturesPaperPanel.jsx` adds the dashboard Futures paper account: opt-in automatic virtual entries, LONG/SHORT signals, 1x–5x leverage selection, manual virtual close, margin/PnL metrics and a 15-second public-snapshot refresh. State is local to the browser and remains PAPER_ONLY; it is not synchronized across devices. The product still has no live order-placement path.
- Without PostgreSQL and the server access token configured, the existing browser-local paper ledger remains in use.
- Never put `DATABASE_URL` or `PAPER_STORE_ACCESS_TOKEN` in Git, frontend variables, or chat.
