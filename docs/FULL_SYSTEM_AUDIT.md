# Full-System Audit and Validation Protocol

## Scope

This project is a public-market analysis dashboard and paper simulator. It is not a live trading bot. Real order placement is not part of the supported scope.

## Confirmed architecture

- React dashboard, Node/Express API and a Cloudflare Worker adapter.
- Binance USDⓈ-M public market data is the primary venue reference.
- The deterministic scanner uses closed 5m, 15m, 1h and 4h candles.
- Paper positions and forward-only telemetry are stored in browser localStorage.
- Optional Gemini, CoinGecko and CoinMarketCap credentials are not required for the deterministic scanner or Binance public candles. Do not add paid providers as a requirement.
- Crypto.com order-book data is a separate venue snapshot and must never be labelled Binance depth.

## Confirmed issues addressed in this audit branch

1. The Node and Worker AI analysis allowlists omitted WIFUSDT even though WIF was present in the market watchlist. WIF is now accepted by both analysis routes.
2. Paper trading and historical backtest defaults used a 20x cap while the safety policy and README specified 3x. Defaults are now 3x; explicit leverage stress tests can still override the setting.
3. Historical diagnostics counted technical candidates in aggregate only. They now separate technical LONG and SHORT candidates, final LONG/SHORT signals, and derivative-filtered candidates by side.
4. Regression tests cover the new directional diagnostics and safer default exposure cap.

## Validation rules before strategy promotion

- Freeze a baseline strategy version and its assumptions before experiments.
- Use completed candles only; signal at candle close and fill no earlier than the next candle open.
- Join historical derivatives only at or before the decision timestamp.
- Keep a strict chronological split: development/training window, validation window, then untouched out-of-sample window.
- Run walk-forward folds across rising, falling, ranging and high-volatility regimes.
- Include maker/taker fee assumptions, spread, adverse slippage, funding where applicable, and conservative stop-first handling.
- Report LONG and SHORT separately, by symbol, regime, exit reason, score band and timeframe.
- Report trade count, win rate, net expectancy, profit factor, max drawdown, exposure, average win/loss, loss streak and data coverage together.
- Compare against a simple baseline and ablation variants. Do not select thresholds solely because they maximize win rate on the same sample.
- Do not claim a target win rate is achieved until the untouched out-of-sample sample has enough trades and positive after-cost expectancy.
- Any missing, stale, malformed or future-dated required input must fail closed to WAIT.

## Free-first operating model

- Primary data: Binance public market endpoints without an API key.
- Local validation: Node.js test runner and Vite build.
- Optional secondary APIs may have quotas or paid tiers. Keep them disabled unless the user independently chooses to configure them.
- No paid AI model is required for deterministic scanning, risk checks, paper execution or historical candle backtests.
- Browser-local telemetry is not durable and stops when the page is closed. A free-tier host must not be represented as guaranteed 24/7 persistence.

## Acceptance gates

A strategy may be considered for continued paper observation only when:
- unit tests and production build pass;
- no look-ahead or duplicate-candle regressions are found;
- directional diagnostics reconcile with the trade ledger;
- all costs are included consistently;
- validation and untouched out-of-sample results are both positive after costs;
- drawdown and risk limits remain within the predeclared policy.

These gates are research controls, not a promise of profitability or a 95% win rate.
