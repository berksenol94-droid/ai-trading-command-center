# AI Trading Command Center

A safety-first cryptocurrency market analysis dashboard with Gemini-assisted commentary.

## Current release: 0.5.0

The current application includes:
- React dashboard for BTCUSDT, ETHUSDT and SOLUSDT.
- Binance USDⓈ-M public REST market data only.
- Closed-candle analysis on 5m, 15m, 1h and 4h timeframes.
- EMA 20/50, RSI 14, MACD, ATR 14, VWAP and pivot reference levels.
- Server-side Gemini market commentary using the Interactions API.
- Responsive dashboard with deterministic multi-timeframe signal radar.
- 30-day historical backtest for BTCUSDT, ETHUSDT and SOLUSDT, using Binance USDⓈ-M 5m public klines and 15 days of indicator warm-up data.
- Server-side market-intelligence adapters for CoinGecko, CoinMarketCap derivatives/liquidations and Crypto.com public order books.
- Side-by-side 30-day historical comparison: technical baseline versus Binance derivatives-aware filter using historical open interest, funding, taker buy/sell volume and global long/short account ratio.
- Market-intelligence context is displayed per asset and passed to Gemini commentary with exchange/source labels.
- Browser-local paper trading ledger with automatic simulated entries, partial take-profit, stop management, fee/slippage estimates, daily loss lock, journal and performance metrics.
- Production Dockerfile for cloud deployment.

## Historical backtest (0.5.0)

- The dashboard includes a **Run 30-day simulation** control. It fetches approximately 45 days of 5m public candles from the user's browser: 15 days are reserved for indicator warm-up and the final 30 days are evaluated.
- Signals are computed using completed candles; simulated entries occur at the following 5m candle open to avoid same-candle lookahead.
- The simulation applies 0.5% risk per trade (sized after estimated entry/stop slippage and round-trip fees), 1.5% daily loss lock, 3x portfolio exposure ceiling, 0.04% fee per fill, 0.02% slippage per fill, and a minimum 2.0 net reward/risk filter.
- If a candle opens beyond a stop level, the backtest models the worse opening price plus adverse slippage. If stop and target are both touched within one candle, stop-first handling is used.
- Results include breakdowns by symbol, LONG/SHORT direction, exit reason, and absolute signal-score band. These diagnostics help identify weak signal groups rather than optimize against one short sample.
- The GitHub-hosted data run was blocked by Binance HTTP 451 for the runner's region. Run historical comparisons from the browser using the user's normal public Binance data access.

## Market intelligence (0.4.0)

- CoinGecko Demo provides aggregated market context: market cap, rolling 24h volume, and 24h price change. The dashboard requests it no more frequently than every 10 minutes in a warm Worker isolate.
- CoinMarketCap Basic provides derivatives market pairs (open interest, funding rate and index basis) and per-coin long/short liquidations. The adapter requests three asset derivative lists plus one liquidation summary no more frequently than every 15 minutes in a warm Worker isolate. At one credit per response, the nominal use is about 11,520 credits per 30-day month if continuously active and exclusively using the key; actual plan billing and provider response credit counts remain authoritative.
- Crypto.com public data is unauthenticated. The app resolves matching BTC/ETH/SOL instruments and reads up to 10 order-book levels. Its book is a Crypto.com venue snapshot, not Binance depth.
- Provider API keys are used only in the server/Worker. Missing or failing providers degrade independently; the UI shows source status.
- Market-intelligence data is currently contextual only. It does not change deterministic LONG/SHORT decisions until its historical quality and predictive value can be tested without look-ahead bias.

## Important safety boundaries

- Paper mode only. Simulated positions use a browser-local ledger; they are not exchange positions and are not synchronized across devices.
- Real order execution is not implemented and no Binance private account connection exists.
- No Binance private account endpoints, signatures, API secrets, transfers or withdrawals.
- The app does not need a Binance API key.
- Gemini receives only public market-derived data, never private account data.
- AI commentary is not a trade authorization and must never be treated as a calibrated probability.
- Stale, incomplete or invalid candles are rejected.
- This is an early development release, not production-ready software and not evidence of profitability.

## Requirements

- Node.js 22 or newer.
- A Gemini API key from Google AI Studio for AI commentary.
- Optional free-tier CoinGecko Demo and CoinMarketCap Basic API keys for external market intelligence. Crypto.com public market data requires no API key.

## Run locally

1. Clone this private repository.
2. Install packages with: **npm install**
3. Copy .env.example to .env.
4. Add your Gemini API key to .env on your own computer. Never paste it into source code or GitHub.
5. Start the app with: **npm run dev**
6. Open http://localhost:5173.

The Vite development server proxies /api requests to the Node API on port 3000.

## Validate

- **npm test**
- **npm run build**
- **docker build -t ai-trading-command-center .**

## Environment

| Name | Purpose |
| --- | --- |
| GEMINI_API_KEY | Server-only Google AI Studio key |
| COINGECKO_DEMO_API_KEY | Optional server-only CoinGecko Demo API key |
| COINMARKETCAP_API_KEY | Optional server-only CoinMarketCap Basic API key |
| GEMINI_MODEL | Gemini model identifier; default is gemini-3.8-flash |
| PORT | API server port; use the hosting provider's injected value |

## Project structure

- src/ — React user interface.
- server/ — Express API, Binance public market data and indicators.
- docs/ARCHITECTURE.md — data flow and component boundaries.
- docs/SAFETY.md — trading safety policy.
- docs/AI_CONTRACT.md — AI input and output contract.
- docs/DEPLOYMENT.md — cloud deployment instructions.
- Dockerfile — production container.

## Cloud deployment

See docs/DEPLOYMENT.md. Gemini, CoinGecko and CoinMarketCap keys belong in the host's server-side Variables / Secrets panel, never in GitHub or browser code.

## Paper trading behavior

- Starting simulated balance: 100 USDT; paper automation is OFF until manually enabled in the dashboard.
- Position risk budget: 0.5% of simulated equity; leverage cap: 3x; daily loss lock: 1.5% of day-start equity.
- Entry and exit estimates include configurable fee and slippage assumptions.
- The engine requires at least 2.0 net reward/risk after estimated costs, and uses conservative stop-first handling when stop and target are touched in the same candle.
- TP1 closes half the position and moves the remaining stop to entry; TP2 closes the remainder.
- Trades, partial exits, events and metrics are stored in this browser's localStorage. Clearing browser data resets the paper ledger.
- The browser must remain open for the 30-second market refresh loop to run. This release is not a 24/7 server-side trading process.

## Roadmap before any Binance private connection

1. Observe paper results across varied market regimes and validate the strategy out of sample.
2. Add server-side persistent storage and scheduled market monitoring if unattended operation is required.
3. Add market microstructure data, spread checks and exchange filter validation.
4. Perform security review and a separate explicit approval process before considering exchange connectivity.

Never add API keys, exchange secrets, account identifiers or personal data to this repository.

Never add API keys, exchange secrets, account identifiers or personal data to this repository.