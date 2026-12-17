# Binance USDⓈ-M Futures Paper Simulation

## Product boundary

The active product direction is Binance USDⓈ-M Futures paper research, not Spot. The dashboard contains a separate Futures paper desk and ledger. Legacy Spot code remains in the repository but is not the active strategy target.

- PAPER_ONLY simulation; no authenticated trading endpoints.
- No real order placement, cancellation, modification, leverage changes, transfers or withdrawals.
- Public market data and deterministic local historical fixtures only.
- 5x hard leverage cap, ISOLATED margin, LONG and SHORT.
- Paper automation defaults OFF and is forced OFF after a page reload.
- A backtest or paper result is not a prediction or evidence of future profitability.

## Live-market paper desk

`src/FuturesPaperDesk.jsx` uses public Binance USDⓈ-M market data for BTCUSDT, ETHUSDT, SOLUSDT and WIFUSDT. It reads exchange filters, mark prices, order book, klines and funding data; calculates EMA, RSI, MACD, ATR and VWAP on closed 5m/15m/1h/4h candles; and routes experimental LONG/SHORT signals to `src/strategy/futuresPaperTrading.js`.

The simulator requires fresh bid/ask data and valid exchange quantity/notional filters. It models isolated collateral, fees, slippage, funding, stop loss, partial TP1, TP2, and approximate liquidation. Contract-specific maintenance-margin tiers and mark-price liquidation reconstruction are not fully modeled; liquidation values are research approximations.

## Historical Futures backtest

`src/strategy/futuresBacktest.js` is a separate deterministic USDⓈ-M Futures historical paper engine. It accepts caller-supplied OHLC candles, timestamped signals and funding rows; it does not fetch data or submit orders.

- Signals are timestamped at a completed candle close; entry is no earlier than the next candle open, and that entry candle's OHLC is evaluated for exits.
- Supports isolated-margin LONG and SHORT, with leverage clamped to 5x.
- Position sizing uses an equity risk budget and available isolated collateral.
- Models entry/exit fees, adverse slippage, spread proxy and funding settlements.
- Intrabar ambiguity is handled conservatively: liquidation first, then stop, then target.
- Includes return, drawdown, win rate, profit factor, expectancy, fees, funding and separate LONG/SHORT statistics.
- Remaining positions are marked out at the final available close.
- The engine is a library with deterministic tests; a historical data acquisition workflow, dashboard controls, and Futures walk-forward runner are not yet integrated.

Input contract:
- `candlesBySymbol`: symbol-to-array map with `openTime`, `closeTime`, `open`, `high`, `low`, `close`.
- `signalsBySymbol`: symbol-to-array map with `signalCandleCloseTime`, `decision` (LONG/SHORT), and `tradePlan.stop` / `tradePlan.target2`.
- `fundingBySymbol`: symbol-to-array map with `fundingTime`, `fundingRate`, optional `markPrice`.

## Validation status and remaining gates

1. Run the full test suite and production build on every change.
2. Add historical USDⓈ-M candle/funding acquisition with pagination, coverage checks, deduplication and timestamp validation.
3. Add a reproducible strategy-to-signal adapter that calculates indicators only from data available at each decision timestamp.
4. Add contract-specific maintenance-margin brackets, mark-price liquidation series, tick/step/min-notional filters and realistic gap fills.
5. Add Futures walk-forward folds and unseen out-of-sample reports, separately for LONG and SHORT.
6. Validate restart persistence, accounting invariants, stale-data fail-closed behavior and duplicate-event idempotency.
7. Keep live execution absent unless a separate explicit product and safety decision is made.

## Local validation

- Node.js 22+
- `npm install`
- `npm test`
- `npm run build`

No private Binance API key is needed for this paper-only workflow. Never place credentials in source code, GitHub or chat.
