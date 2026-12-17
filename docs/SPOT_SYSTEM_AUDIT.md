# Whole-System Audit — Spot-Only Research Build

Audit date: 2026-12-17
Audited branch: `fix/backtest-market-regimes`
Scope: application UI, public market data, deterministic scanner, paper ledger, historical backtest, worker/API, optional providers, CI and deployment docs.

## Executive finding

The repository was not consistently a spot system. The UI and paper engine used Binance USDⓈ-M Futures market data, supported LONG and SHORT paper positions, and had a leverage ceiling. The historical backtest and walk-forward code also had different market assumptions. This audit moves the core path to Binance Spot, LONG-only, cash-funded paper simulation. This is a research environment, not a proven profitable strategy.

## Changes made in this audit branch

1. **Spot market feed:** browser market candles and depth now use Binance Spot public REST endpoints; Node market snapshot uses Spot klines.
2. **Spot historical backtest:** browser backtest uses Spot 5m klines, 15-day warm-up, 30-day test, LONG-only and 1x.
3. **Spot walk-forward runner:** the existing 105-day runner uses Spot public klines, three independent 30-day out-of-sample folds and 15-day warm-up.
4. **Data integrity:** duplicate candles are removed, coverage and missing 5m bars are reported, and the runner fails below 99.5% coverage.
5. **Scanner policy:** default scanner produces LONG or WAIT; SHORT research requires an explicit opt-in in isolated tests.
6. **Paper policy:** paper engine enforces LONG-only, no leverage and a maximum 1x exposure ceiling.
7. **Cash accounting:** entry reserves quote cash plus entry fee; exits return sale proceeds net of exit fees; equity includes cash plus marked spot inventory; realized PnL is calculated from closed trades only.
8. **Legacy ledger isolation:** UI now uses a new spot ledger storage key so old Futures-era paper positions are not silently imported.
9. **AI commentary:** instructions are aligned with spot LONG-only analysis; AI remains optional and cannot authorize a trade.
10. **Documentation:** README and safety policy now describe the free-first spot-only model and disclose remaining limitations.

## Architecture and free operating model

- React/Vite dashboard; Node/Express API; optional Cloudflare Worker.
- Binance Spot public endpoints are the core market source; no Binance API key is needed for public candles/depth.
- Node.js built-in test runner and Vite build are local validation tools.
- Gemini, CoinGecko Demo and CoinMarketCap are optional; they are not required for deterministic scanning or paper simulation. Quotas and billing terms may apply to optional providers.
- Crypto.com order book is a different venue's data and must not be represented as Binance depth.
- Paper history is browser localStorage only; it is not shared or durable server-side and collection stops when the page is closed.

## Known limitations that remain

- Historical order-book depth and synchronized order-book event streams are not backfilled. Historical spread/slippage are proxies.
- Binance Spot LOT_SIZE/MARKET_LOT_SIZE and MIN_NOTIONAL/NOTIONAL validation is applied to paper fills; tick-size validation for price rounding is still not implemented.
- Paper ledger is browser-local, not transactional server-side storage. It is suitable for controlled observation, not unattended 24/7 monitoring.
- The legacy optional Futures read-only account adapter/panel remains in the repository, clearly labelled as legacy and not used by the spot strategy. It is not needed for the core free workflow.
- Some optional market-intelligence adapters are Futures/perpetual-oriented and remain contextual only. They must not affect spot signals unless separately validated.
- Public API rate limits, regional restrictions and service availability can interrupt data collection.
- The historical runner's CI workflow is dispatchable from the default branch; feature-branch code must be reviewed and merged by the repository owner before a default-branch dispatch can use it. No merge or deployment is performed by this audit.

## Required validation gates

Before calling the strategy robust:
1. Latest branch CI must pass tests and build.
2. Run the 105-day Spot walk-forward job and retain its JSON artifact.
3. Verify data coverage, per-fold trade counts, return, max drawdown, profit factor and net expectancy after costs.
4. Run separate BTC, ETH and SOL attribution; report symbol, regime, entry/exit reason and score band.
5. Compare with buy-and-hold and a simple baseline over the same periods.
6. Add longer independent periods (at least 6–12 months) and paper-forward observation before drawing conclusions.
7. Do not optimize thresholds against the final out-of-sample folds.
8. Do not claim 95% win rate or profitability unless statistically supported by a large untouched sample; even then it is not a future guarantee.

## Safety

No live orders, leverage, transfer or withdrawal operations are introduced. Real-money use remains out of scope. This audit makes the simulator more internally consistent; it does not establish an edge or guarantee any return.
