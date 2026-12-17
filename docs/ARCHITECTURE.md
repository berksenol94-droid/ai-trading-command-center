# System Architecture — Spot-Only Research Mode

## Components

- React/Vite dashboard for public market monitoring and local paper ledger.
- Node/Express API for server health, public Spot market snapshots and optional AI commentary.
- Binance Spot public REST API for 5m, 15m, 1h, 4h, 1d candles and public order-book snapshots.
- Deterministic indicator/scanner/risk modules shared by the dashboard and backtest.
- Browser-local paper ledger; no exchange order execution.
- Optional Cloudflare Worker for secondary public market context and optional AI commentary.

## Data flow

1. Dashboard requests closed Binance Spot candles for BTCUSDT, ETHUSDT, SOLUSDT and WIFUSDT.
2. Invalid, incomplete or open candles are rejected.
3. Indicators are calculated from closed candles only.
4. Scanner produces LONG or WAIT by default; bearish conditions are WAIT in the spot strategy.
5. Paper engine independently validates LONG-only, fresh data, stop/target geometry, risk budget, daily loss limit, available quote cash and Binance Spot exchange quantity/notional filters.
6. Historical Spot backtests reserve notional plus entry fee from quote cash, mark open inventory at market less estimated exit fee, and credit net sale proceeds on partial/full exits. The derivatives-research simulation retains its separate accounting path.
6. The paper engine reserves quote cash plus entry fee; exit proceeds are returned net of fees.
7. UI displays market structure, signal evidence, paper ledger and risk metrics.
8. Optional AI commentary may explain public market evidence but cannot authorize a trade or override local checks.

## Timeframes

- 4h: primary regime and major structure.
- 1h: directional confirmation.
- 15m: setup and retest context.
- 5m: entry confirmation.
- 1d: broader structure only.

Open candles are never treated as closed confirmation.

## Historical validation

- Browser test: 15-day warm-up and 30-day Spot out-of-sample period.
- GitHub runner: 15-day warm-up and three sequential independent 30-day Spot out-of-sample folds.
- Signals are computed at a closed 5m candle; entries are simulated no earlier than the next 5m open.
- Duplicate candle times are removed and historical data coverage is measured. Coverage below 99.5% fails closed.
- Historical spread/slippage are explicit proxies; historical order-book depth is not reconstructed.
- Each fold report includes a fee/slippage-adjusted equal-weight buy-and-hold baseline; the strategy must beat this baseline after costs across unseen periods before any strategy promotion.

## Optional providers

- Gemini: optional explanatory commentary; not required by the deterministic scanner.
- CoinGecko Demo and CoinMarketCap: optional secondary market context; quotas/terms may apply.
- Crypto.com order book: separate venue context only; never label it as Binance liquidity.
- Legacy Binance Futures account adapter: read-only, optional and not used by the Spot strategy.

## Resilience and safety

- Use UTC internally; localize only for display.
- Reject NaN, infinity, nonpositive prices, malformed candles and stale data.
- Fail closed to WAIT when required market inputs are unavailable.
- Paper automation starts OFF and browser-local state is not durable server-side.
- No live order, cancellation, leverage, transfer or withdrawal capability is part of the strategy.
- Never send credentials or private account data to AI providers.

## Known limitations

- The localStorage paper ledger is single-browser only and stops collecting when the page is closed.
- There is no 24/7 market collector, durable server database, synchronized event-level order book or historical depth backfill.
- Exchange lot size, tick size and minimum-notional validation are not yet part of the simulated execution adapter.
- Free-tier quotas and public API availability are not guaranteed.
