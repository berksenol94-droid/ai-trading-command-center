# AI Trading Command Center

Binance USDⓈ-M Futures market analysis, virtual paper trading and historical strategy validation.

## Operating model

- Market: Binance USDⓈ-M Futures public market data (USDT perpetuals).
- Execution: PAPER_ONLY. All positions use virtual USDT; no exchange order placement is implemented.
- Position direction: LONG and SHORT.
- Default virtual balance: 100 USDT.
- Default isolated leverage: 5x (selectable in the dashboard).
- Default risk budget: 0.5% of virtual equity per position.
- Daily loss lock: 1.5% of session-start virtual equity.
- Default maximum open positions: 2.
- Fees, adverse slippage, funding settlements and estimated liquidation are included in the paper model.
- The browser paper engine runs only while the dashboard is open. It is not a 24/7 server bot.

## Public market data

- BTCUSDT, ETHUSDT, SOLUSDT and WIFUSDT.
- Closed 5m, 15m, 1h, 4h and 1d Futures contract candles.
- Separate mark-price 5m candles for liquidation checks.
- Mark price, index price, funding rate and funding settlement history.
- EMA 20/50, RSI 14, MACD, ATR 14, VWAP and pivot references.
- No Binance private API credentials are required for market data or simulation.
- AI commentary is descriptive only and cannot override deterministic risk controls.

## Futures Paper Trading

- Virtual isolated-margin positions with configurable 1x/2x/3x/5x leverage.
- Long and Short positions, risk-budget sizing, stop loss, TP1 partial close and TP2 final close.
- Funding settlements are applied to open positions when their settlement timestamps occur.
- Liquidation checks use separate mark-price OHLC, not contract-price lows/highs.
- If required mark/contract candle history has a gap, the virtual engine pauses and requires manual review rather than silently skipping the missing interval.
- Paper state is stored in browser localStorage. It is not synchronized across devices or durable server-side account storage.
- A browser tab must remain open for forward paper simulation. This is not an execution bot and never sends real orders.

## Historical Futures validation

- `src/strategy/futuresBacktest.js` exposes `runFuturesPaperBacktest(...)`, requiring separate contract candles, mark-price candles and funding history.
- `src/strategy/storedFuturesMarket.js` paginates stored Futures history (5,000 candles per page, up to 50,000 per symbol) and validates every response.
- `src/strategy/storedFuturesWalkForward.js` runs chronological out-of-sample folds: 15-day warm-up and three 30-day test folds by default.
- Each fold requires at least 99.5% contract candle coverage, 99.5% mark-price coverage, aligned contract/mark timestamps, cross-symbol alignment and at least one funding settlement.
- Results include fold returns, drawdowns, trade counts, win rate and profit factor.
- No win rate or profitability is promised. A backtest is a simulation, not a prediction of future results.

### Historical data bootstrap

Set these server-side variables:

- `DATABASE_URL`
- `FUTURES_MARKET_COLLECTOR_ENABLED=true`
- `FUTURES_MARKET_BACKFILL_DAYS=105` (default)

On startup, the server backfills public USDⓈ-M Futures contract candles, mark-price candles and funding settlements. It refuses to accept a backfill with less than 99.5% closed-candle coverage or misaligned contract/mark timestamps. Then an in-process collector stores new closed 5m candles and funding/mark snapshots. The collector runs only while the Node service is alive; it is not a guaranteed 24/7 scheduler.

## API endpoints

- `GET /api/futures/market` — cached multi-timeframe Futures snapshot, mark price, funding, mark candles.
- `GET /api/paper/futures/candles` — stored Futures contract candles.
- `GET /api/paper/futures/mark-candles` — stored mark-price candles.
- `GET /api/paper/futures/funding` — stored funding settlements.
- `GET /api/paper/futures/mark-prices` — latest stored mark-price snapshots.

Historical endpoints return public market data only and do not expose private account information.

## Important limitations

- Liquidation uses configurable maintenance-margin and liquidation-fee assumptions. It is not a Binance tier-exact liquidation engine or guarantee.
- Historical order-book depth and exact execution fills are not reconstructed. Spread and slippage are conservative proxies.
- The paper engine uses browser state and requires the dashboard to stay open.
- Public market data can be rate-limited or region-restricted. Failed or incomplete feeds must not be treated as valid test results.
- Never treat AI confidence as a calibrated probability.

## Run locally

1. Install Node.js 22 or newer.
2. Clone this private repository.
3. Run `npm install`.
4. Copy `.env.example` to `.env` for optional server-side services.
5. Run `npm run dev`.
6. Open `http://localhost:5173`.

Validation:
- `npm test`
- `npm run build`
- `docker build -t ai-trading-command-center .`

## Safety

- No real orders, transfers or withdrawals.
- No private Binance credentials are required for public Futures market data or paper simulation.
- Never enable trade or withdrawal permissions for any API key.
- Keep paper trading separate from real funds.
