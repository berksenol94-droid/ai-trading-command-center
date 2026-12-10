# AI Trading Command Center

A safety-first cryptocurrency market analysis dashboard with Gemini-assisted commentary.

## Current release: 0.1.0

The first application slice includes:
- React dashboard for BTCUSDT, ETHUSDT and SOLUSDT.
- Binance USDⓈ-M public REST market data only.
- Closed-candle analysis on 5m, 15m, 1h and 4h timeframes.
- EMA 20/50, RSI 14, MACD, ATR 14, VWAP and pivot reference levels.
- Server-side Gemini market commentary using the Interactions API.
- Responsive dark dashboard and indicator unit tests.
- Production Dockerfile for cloud deployment.

## Important safety boundaries

- Analysis-only mode. A paper-trading simulator is planned but is not included in this first release.
- Real order execution is not implemented.
- No Binance private account endpoints, signatures, API secrets, transfers or withdrawals.
- The app does not need a Binance API key.
- Gemini receives only public market-derived data, never private account data.
- AI commentary is not a trade authorization and must never be treated as a calibrated probability.
- Stale, incomplete or invalid candles are rejected.
- This is an early development release, not production-ready software and not evidence of profitability.

## Requirements

- Node.js 22 or newer.
- A Gemini API key from Google AI Studio for the AI commentary feature. Market data and technical indicators work without it.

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

See docs/DEPLOYMENT.md. A real Gemini key belongs in the host's server-side Variables / Secrets panel, never in GitHub or browser code.

## Roadmap

1. Paper-trading ledger with deterministic sizing, fees and slippage.
2. Stop / target simulation and daily risk limits.
3. Position history, PnL, drawdown, audit history and replayable market snapshots.
4. Better market-structure and signal validation.
5. Deployment hardening, monitoring and expanded tests.

Never add API keys, exchange secrets, account identifiers or personal data to this repository.