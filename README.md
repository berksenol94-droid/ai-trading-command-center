# AI Trading Command Center

Binance USDⓈ-M Futures paper-simulation research dashboard in active development. The Futures paper desk is the active target; legacy Spot research panels remain in the repository.

## Active Futures direction

- Binance USDⓈ-M Futures paper simulation only; no authenticated order execution.
- LONG/SHORT, ISOLATED margin, default and hard-capped 5x leverage.
- BTCUSDT, ETHUSDT, SOLUSDT and WIFUSDT scanner across closed 5m/15m/1h/4h candles.
- Paper automation starts OFF and is forced OFF after reload.
- A separate deterministic historical Futures backtest library supports next-candle entries, isolated collateral, fees, spread/slippage proxies, funding, mark-price liquidation checks and separate LONG/SHORT statistics.
- Public historical contract/mark candles, funding and exchange filters are paginated/validated; closed-candle scanner signals are rebuilt without lookahead.
- Run `npm run backtest:futures -- --days=30` for a JSON paper report, or `npm run backtest:futures -- --days=90 --folds=3 --warmup-days=15` for chronological out-of-sample folds. The Futures historical GitHub Actions workflow runs for relevant pull requests and pushes to `main`, can also be started manually, and retains a downloadable JSON report artifact for 30 days.

See `docs/FUTURES_PAPER_MODE.md` for exact scope, input contract, limitations and remaining validation gates.

## Legacy Spot operating model (not the active target)

## Operating model

- Market: Binance Spot public market data.
- Strategy: LONG-only; no margin, no futures positions, no leverage.
- Execution: simulated paper trades only. No exchange order placement is implemented.
- Default paper balance: 100 USDT (virtual).
- Default risk budget: 0.5% of current paper equity per position.
- Daily loss lock: 1.5% of session-start equity.
- Maximum open positions: 2.
- Maximum portfolio exposure: available quote cash (1x, fully cash-funded).
- Paper automation starts OFF and requires a manual dashboard action.
- The deterministic scanner and historical backtests do not require an AI key or paid data provider.

## Free data and optional services

Required:
- Binance public Spot REST endpoints (no API key for public candles and order book).
- Node.js 22+, npm, browser localStorage.

Optional:
- Gemini API key for AI commentary. Availability, quota and billing depend on Google's current account terms; the core scanner does not depend on it.
- CoinGecko Demo and CoinMarketCap API keys are optional contextual feeds. They are not required for spot signals or paper trading; CoinMarketCap may have credit limits.
- Crypto.com public order book is secondary venue context only, never Binance execution depth.

The optional legacy Futures account panel is read-only and is not used by the spot strategy. Do not configure private exchange credentials to use the core system.

## Market analysis

- BTCUSDT, ETHUSDT, SOLUSDT and WIFUSDT watchlist.
- Closed 5m, 15m, 1h, 4h and 1d candles.
- EMA 20/50, RSI 14, MACD, ATR 14, VWAP and pivot references.
- Deterministic multi-timeframe signal radar. Bearish setups produce WAIT in the default spot mode; SHORT research is available only when explicitly enabled in isolated scanner tests.
- Missing/invalid required indicators fail closed to WAIT.
- AI commentary is descriptive only and cannot authorize a trade or override deterministic risk controls.

## Spot paper ledger

- Paper state is stored in this browser's localStorage. It is not synchronized across devices and is not durable server-side storage.
- Cash is reserved when a simulated LONG is opened; sale proceeds are returned on close.
- Position sizing is constrained by stop-risk budget, available USDT cash and Binance Spot LOT_SIZE/MARKET_LOT_SIZE/MIN_NOTIONAL filters.
- Missing or invalid exchange filters block new paper entries.
- Entries require a fresh, valid Binance Spot best bid/ask snapshot; a missing, crossed or stale book blocks new paper entries.
- Fees and adverse slippage are deducted at simulated entry and exit.
- Stop/target conflicts within one candle use conservative stop-first handling.
- TP1 sells half and moves the remaining stop to entry; TP2 closes the remainder.
- The browser must remain open for the 30-second market refresh loop. This is not a 24/7 service.
- Paper ledger v2 uses a new localStorage key; previous Futures-era paper state is not imported.

## Historical validation

- Browser backtest: 15-day indicator warm-up plus 30-day test period, Binance Spot 5m candles, LONG-only, 1x, virtual 100 USDT.
- Walk-forward runner: 15-day warm-up plus three independent 30-day out-of-sample folds, BTC/ETH/SOL, spot candles, LONG-only, 1x. The GitHub Actions workflow uploads a JSON report artifact when manually dispatched or triggered from main.
- Data quality: duplicate rows are removed; missing 5m bars and coverage are reported; the run fails closed below 99.5% coverage.
- Signal at completed candle close; historical entry no earlier than the next 5m candle open.
- Reports include return, drawdown, win rate, profit factor, trades, symbol, side, market-regime attribution and a fee/slippage-adjusted equal-weight buy-and-hold benchmark.
- No 95% win rate or profitability is promised. Promote a strategy only after sufficiently large, unseen out-of-sample samples show positive after-cost expectancy and acceptable drawdown.

### Important limitations

- Historical order-book snapshots are not backfilled. Spread and slippage remain explicit conservative proxies in historical tests.
- The walk-forward public runner currently uses spot OHLCV only; it does not reconstruct historical order-book depth, taker flow or exact execution fills.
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

- No real orders, transfers, withdrawals or leverage operations.
- Never commit credentials or paste them into source code, GitHub or chat.
- The active Futures desk is strictly simulated and does not use authenticated exchange trading endpoints.
- Never treat AI confidence as a calibrated probability.
- Keep paper trading separate from real funds.

## Optional durable paper storage

- PostgreSQL persistence is optional and disabled unless both `DATABASE_URL` and `PAPER_STORE_ACCESS_TOKEN` are configured on the server.
- The paper API is protected by a same-origin login exchange and an eight-hour HttpOnly, SameSite=Strict cookie. The access token is never stored in browser localStorage.
- `POST /api/paper/session` establishes the session; `GET /api/paper/state` reads the single-user paper ledger; `PUT /api/paper/state` saves a PAPER_ONLY snapshot and idempotently appends event records.
- The server creates the `paper_state`, `paper_events` and `market_candles` tables on first successful store access. The market candle table is reserved for the always-on collector; no 24/7 collector is claimed until its scheduled worker is deployed and monitored.
- Without PostgreSQL and the server access token configured, the existing browser-local paper ledger remains in use.
- Never put `DATABASE_URL` or `PAPER_STORE_ACCESS_TOKEN` in Git, frontend variables, or chat.
