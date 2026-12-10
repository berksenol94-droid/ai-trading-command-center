# Architecture

## Runtime topology

- React + TypeScript client for visualization and controls.
- Node.js server for secrets, market-data aggregation and Gemini calls.
- Binance public USDⓈ-M Futures REST/WebSocket data only.
- Deterministic indicator, support/resistance and risk modules.
- Paper-trading engine only.

## Data flow

1. Public exchange streams update normalized market snapshots.
2. Candles are stored by symbol and timeframe.
3. Indicators and market structure are calculated deterministically.
4. At closed-candle boundaries, a compact market snapshot may be sent to Gemini.
5. Gemini returns schema-validated commentary and a proposed setup.
6. Local validators reject proposals that violate data freshness, risk, sizing, reward/risk, or market constraints.
7. The paper engine records simulated fills, fees, slippage and exits.
8. The UI renders the current position and audit history.

## Timeframes

- 4h: primary regime and major structure.
- 1h: directional confirmation.
- 15m: setup and retest context.
- 5m: entry confirmation.

An open candle must not be treated as closed-candle confirmation.

## AI boundaries

Gemini must not calculate authoritative balances, position quantities, fills, realized PnL or risk limits. These are deterministic local calculations. The AI may explain evidence and propose a setup; the local engine is authoritative.

## Resilience

- Reconnect with bounded exponential backoff and jitter.
- Track last event time and mark data stale after configured thresholds.
- Use UTC internally; localize only for display.
- Reject NaN, infinity, nonpositive prices, malformed candles and out-of-order events.
- Persist paper-trade state transactionally.
- On persistence failure, stop opening positions and expose a visible system fault.
- Never silently replace missing exchange data with mock values.
