# Full-System Audit and Validation Protocol

## Scope

This project is a free-first public-market analysis dashboard and cash-funded paper simulator. It is not a live trading bot. Real order placement is not part of the supported scope.

## Confirmed architecture on the current audit branch

- React/Vite dashboard, Node/Express API and optional Cloudflare Worker adapter.
- Binance Spot public REST market data is the primary market-data source for the core strategy.
- The deterministic scanner evaluates closed candles across 5m, 15m, 1h and 4h timeframes; the dashboard also displays 1d structure.
- Production paper trading is LONG-only, 1x, fully cash-funded and browser-local.
- Spot entries require valid exchange filters and a fresh, uncrossed Binance Spot best bid/ask snapshot.
- Optional Gemini, CoinGecko and CoinMarketCap credentials are not required for deterministic scanning, paper risk controls or historical candle backtests.
- Crypto.com order-book data, when configured, is secondary venue context and must never be labelled Binance depth.
- Legacy Futures/account research code is isolated from the production Spot scanner and paper ledger.

## Implemented safety and accounting controls

1. Default production scanner behavior is LONG or WAIT; SHORT is only available through explicit isolated research opt-in.
2. Spot paper entries reserve purchase notional plus entry fee from available quote cash.
3. Spot exits return sale proceeds net of exit fee; marked equity includes spot inventory and estimated exit fees.
4. Spot paper positions are capped at 1x and cannot be short.
5. Binance Spot MARKET_LOT_SIZE/LOT_SIZE and MIN_NOTIONAL/NOTIONAL filters are parsed; missing or invalid filters fail closed.
6. Paper entries reject missing, stale, future-dated, crossed or invalid order books.
7. The historical Spot engine uses cash-funded accounting, no leverage and no short positions.
8. The walk-forward runner uses 15 days of warm-up plus three independent 30-day out-of-sample folds on Binance Spot 5m candles.
9. Walk-forward data coverage below 99.5% fails closed; duplicate rows and missing bars are reported.
10. Each historical fold is compared with a fee-, spread- and slippage-adjusted equal-weight buy-and-hold benchmark.

## Known limitations — not yet production-complete

- Browser paper state and forward observation records use localStorage; they are not synchronized, durable server-side records and are not guaranteed to survive browser data clearing.
- Market refresh and forward observation run only while the dashboard is open; there is no guaranteed 24/7 collector or scheduler in the browser.
- Historical order-book depth, taker flow and exact historical execution fills are not backfilled. Historical spread/slippage are explicit proxies.
- The walk-forward GitHub workflow is configured for manual dispatch or pushes to main. A report must be generated and inspected before claiming historical strategy validation is complete.
- Public exchange endpoints may be rate-limited or region-restricted. Incomplete or blocked downloads are failures, not valid performance evidence.
- Optional private read-only account display is separate from the Spot strategy and is not needed by the core application.

## Validation rules before strategy promotion

- Freeze a baseline strategy version and assumptions before experiments.
- Use completed candles only; signal at candle close and fill no earlier than the next candle open.
- Keep strict chronological separation between development, validation and untouched out-of-sample data.
- Evaluate rising, falling, ranging and high-volatility regimes.
- Include fees, spread, adverse slippage and conservative stop-first handling.
- Report results by symbol, regime, exit reason and score band, alongside trade count, win rate, net expectancy, profit factor, max drawdown, exposure, average win/loss and loss streak.
- Compare against simple benchmarks and ablation variants; do not optimize thresholds solely for win rate on the same sample.
- Do not claim a target win rate or profitability without sufficient unseen out-of-sample trades and positive after-cost expectancy.
- Missing, stale, malformed or future-dated required input must fail closed to WAIT.

## Free-first operating model

- Primary data: Binance public Spot endpoints without an API key.
- Core validation: Node.js test runner and Vite production build.
- Optional secondary APIs may have quotas or paid tiers; they must not be required for the core scanner or paper simulator.
- A free-tier host must not be represented as guaranteed durable storage or 24/7 operation.

## Acceptance gates

The application may be considered technically complete for paper research only when:
- unit tests and production build pass;
- all primary dashboard controls and API paths are exercised end to end;
- Spot accounting, filters, data freshness and LONG-only constraints pass regression tests;
- the 105-day walk-forward run completes with valid coverage and its report is inspected;
- data-source failures and browser storage failures are surfaced clearly;
- documented limitations match actual runtime behavior.

A strategy may be considered for continued paper observation only when validation and untouched out-of-sample results are positive after costs with acceptable drawdown and adequate trade counts.

These gates are research controls, not a promise of profitability or a 95% win rate. No real orders, leverage, transfers or withdrawals are authorized by this audit.
