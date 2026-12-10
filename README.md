# AI Trading Command Center

A safety-first cryptocurrency market analysis and paper-trading dashboard.

## Project status

This repository is the initial application scaffold. It is **not production-ready** and does not submit real exchange orders.

## Safety boundaries

- Public Binance market data only.
- No private Binance account endpoints.
- No real order placement or withdrawals.
- Gemini API keys must be stored as server-side environment secrets and must never be committed.
- AI output is advisory; deterministic validation and risk limits must run locally before any simulated trade.
- Stale, invalid, incomplete, or inconsistent market data must block new simulated entries.

## Planned capabilities

- BTCUSDT, ETHUSDT, SOLUSDT market monitoring.
- 5m, 15m, 1h and 4h candles.
- EMA, RSI, MACD, ATR, ADX and VWAP indicators.
- Support/resistance zones from confirmed swing pivots and volatility-aware clustering.
- Gemini-assisted structured market commentary.
- Independent paper-trading engine with entry, stop, targets, fees and slippage.
- Position history, PnL, drawdown and audit log.
- Unit tests and health checks.

## Development

See `docs/ARCHITECTURE.md` and `docs/SAFETY.md` for implementation boundaries.

Never add API keys, exchange secrets, account identifiers, or personal data to this repository.
