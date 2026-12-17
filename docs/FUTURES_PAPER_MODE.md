# Binance USDⓈ-M Futures Paper Simulation

## Product direction

The active development direction is a Futures research and paper-simulation workflow, not a Spot-only strategy. The Spot implementation remains legacy code. A separate Futures paper desk is now mounted in the dashboard; its automated strategy and historical backtest integrations remain incomplete.

## Hard safety boundary

- Paper-only. All balances, positions, fills, fees, funding settlements and liquidations are simulated.
- Use public Binance USDⓈ-M market data and deterministic local fixtures only.
- Do not configure or call authenticated trading endpoints.
- Do not submit, cancel or modify real orders; do not change account leverage or margin mode.
- Do not transfer funds or withdraw.
- A successful paper test is not authorization for live trading.

## Current simulator module

`src/strategy/futuresPaperTrading.js` is an isolated-margin paper ledger independent of the legacy Spot ledger.

- Virtual starting balance: 100 USDT by default.
- Default leverage: 5x; hard cap: 5x.
- Margin mode: ISOLATED.
- Supports LONG and SHORT.
- Position sizing uses a stop-risk budget and available isolated margin.
- Requires fresh bid/ask data, a mark price, and valid quantity/notional filters.
- Models entry/exit fee, adverse slippage, funding settlements, partial take-profit, stop loss and liquidation.
- Estimates a liquidation price from isolated wallet, position size and maintenance/liquidation fee assumptions.
- The simulator starts disabled; a user-facing control must explicitly enable paper processing.
- This module is not yet wired into the dashboard or historical Futures backtest. Do not describe the full app as Futures-ready until those integrations and end-to-end tests are complete.

## Accounting

- Free balance is reduced by initial margin and entry fee when a paper position opens.
- Isolated wallet tracks reserved margin, entry fee and funding cashflows.
- Unrealized PnL is calculated from mark price, not last trade price.
- On close, remaining isolated collateral and realized PnL are returned to free balance, net of exit fee.
- Funding is charged to LONG when the funding rate is positive and credited to SHORT; the inverse applies for negative funding.
- Liquidation uses a conservative maintenance-margin plus liquidation-fee threshold. The estimate is a research approximation and must be checked against Binance's current contract-specific risk brackets before any live-use discussion.

## Validation gates before any live-trading discussion

1. Integrate the simulator into the dashboard with a clearly visible PAPER badge and a separate Futures ledger key.
2. Fetch Binance USDⓈ-M public mark price, depth, exchangeInfo, klines, funding rate/time and leverage-bracket metadata where publicly available.
3. Implement contract-specific tick size, step size, minimum quantity and notional validation.
4. Add realistic funding-time alignment, mark-price candle liquidation checks, maintenance-margin tiers, partial-close accounting and gap/slippage behavior.
5. Add Futures historical backtests and chronological walk-forward validation using only data available at each decision timestamp.
6. Verify accounting invariants, liquidation edge cases, stale-data fail-closed behavior, restart persistence and duplicate event idempotency.
7. Run the complete test suite and production build. Record exact results; never infer that checks passed.
8. Keep live execution absent until a separate explicit product and safety decision is made.

A backtest or paper result does not prove future profitability or guarantee any win rate.
