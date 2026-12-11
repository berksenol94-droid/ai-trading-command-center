# Architecture

## Runtime topology

- React + TypeScript client for visualization and controls.
- Node.js server for secrets, market-data aggregation and Gemini calls.
- Binance public USDⓈ-M Futures REST market data for the primary execution venue.
- Server-side CoinGecko aggregate market context, CoinMarketCap derivatives/liquidations and Crypto.com public order-book snapshots as separate secondary data sources.
- Deterministic indicator, support/resistance and risk modules.
- Paper-trading engine only.

## Data flow

1. Public exchange streams update normalized market snapshots.
2. Candles are stored by symbol and timeframe.
3. Indicators and market structure are calculated deterministically.
4. Market intelligence is fetched server-side, normalized and labelled by provider/venue; provider failures are isolated and surfaced to the UI.
5. The Gemini request may receive the selected asset's secondary market context, with explicit rules not to mislabel another exchange's book as Binance data.
6. At closed-candle boundaries, a compact market snapshot may be sent to Gemini.
7. Gemini returns schema-validated commentary and a proposed setup.
8. Local validators reject proposals that violate data freshness, risk, sizing, reward/risk, or market constraints.
9. The paper engine records simulated fills, fees, slippage and exits.
10. The UI renders market intelligence, the current position and audit history.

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

## Market-intelligence boundaries

- CoinGecko is aggregate/global market context, not the Binance executable price.
- CoinMarketCap OI/funding rows are treated as Binance-specific only when the returned exchange slug is `binance`; liquidation figures are aggregated per asset across tracked derivatives venues.
- Crypto.com order-book snapshots belong to Crypto.com. They must never be described as Binance order-book depth.
- These feeds are initially contextual and are not added to deterministic signal scores until historical availability, timestamps and out-of-sample predictive value have been validated. Current snapshots must never be injected into historical backtests.
- Provider polling uses independent caches and missing sources do not fabricate values or stop unrelated providers.


## Historical derivatives overlay

- Browser-side backtest retrieves 2h public OI, taker buy/sell volume and global long/short account ratio for each tracked symbol, plus funding-rate history.
- The test requires sufficient rows; it fails closed rather than running with missing derivatives history.
- OI, global ratio and funding records are joined by their documented timestamps. Taker rows are considered available at period end, not their start timestamp.
- The derivatives-aware evaluator is a veto/confirmation layer over the existing technical candidate. It checks taker-flow alignment and flags a side as crowded only when OI is building and funding plus global long/short ratio agree.
- The baseline and overlay are backtested separately on the same price series and simulated execution assumptions.
- Current CoinMarketCap rolling liquidation totals, CoinGecko aggregate data and Crypto.com order books cannot be retroactively used in the historical run. No actual liquidation-price heatmap is claimed.

## Forward-only market telemetry

- The browser polls a Binance USDⓈ-M top-20 depth snapshot alongside 5m/15m/1h/4h closed candles. It summarizes the best bid/ask spread and top-10 bid/ask notional imbalance; this REST snapshot is not a synchronized streaming order book.
- Every five minutes, the browser stores a compact observation of Binance depth, CoinGecko 24h context, CoinMarketCap rolling liquidation totals and Crypto.com order-book imbalance in `localStorage`.
- The log is capped at 2,016 samples (roughly seven days) and only records while the dashboard is open. It is a prospective paper-observation dataset, not a backfill and not server-side 24/7 monitoring.
- These current-only observations are not passed into historical backtest candles. Their predictive value must be evaluated on later outcomes after enough samples have accumulated.
