# Spot Trading Safety and Controls

## Non-negotiable limits

- The strategy and paper engine are Binance Spot, LONG-only, and unleveraged.
- Paper automation starts OFF and requires an explicit dashboard action.
- No real order placement, cancellation, leverage-setting, transfer or withdrawal endpoint is part of the strategy.
- The optional legacy Binance Futures account adapter is read-only and is not used by the spot strategy.
- Gemini and secondary market-intelligence providers are optional. Deterministic scanning, risk checks and paper execution must work without paid AI or data subscriptions.
- Never send private account data or API credentials to AI providers.

## Fail-closed conditions

Block new simulated positions when:
- Market data is stale, disconnected, incomplete or future-dated.
- Binance Spot order book is missing, crossed, malformed or older than the configured freshness window.
- Any required timeframe lacks sufficient closed candles.
- Indicator input contains invalid values.
- Bid/ask is crossed, malformed or stale when depth is used.
- Stop distance is zero or invalid.
- Reward/risk after estimated fees and slippage is below policy.
- Daily loss limit has been reached.
- Local persistence is unavailable.
- Available quote cash cannot fund the full simulated position plus entry fee.
- Binance Spot exchange filters are missing/invalid or normalized quantity violates step size, min/max quantity or minimum notional.
- Portfolio exposure would exceed cash balance (maximum 1x).
- The signal is not LONG.
- Any required risk or market field is missing.

## Initial spot paper defaults

- Starting simulated balance: 100 USDT.
- Per-trade risk budget: 0.5% of current equity.
- Daily stop: 1.5% of session-start equity.
- Maximum leverage: 1x; no margin or borrowing.
- Maximum two open positions.
- Maximum gross exposure: available USDT cash.
- Minimum net reward/risk: 2.0 after estimated fees and slippage.
- Estimated fee: 0.04% per fill; estimated slippage: 0.02% per fill (research assumptions; verify actual Binance fee tier and market conditions before any future live consideration).
- No SHORT, averaging down or martingale.

## Accounting and execution simulation

- Entry requires a fresh, valid Binance Spot best bid/ask snapshot and uses the best ask plus adverse slippage.
- Entry reserves quote cash equal to notional plus entry fee.
- Partial and full exits return sale proceeds net of exit fee to quote cash.
- Position market value plus free cash determines equity; unrealized PnL is reported separately.
- Historical signals are calculated from completed candles; entries occur no earlier than the next 5m open.
- Stop/target conflicts within one candle use conservative stop-first handling.
- Stop gaps use the worse observed candle open plus adverse slippage.
- TP1 closes half and moves the remaining stop to entry; TP2 closes the remainder.
- Historical spread/slippage are proxies, not reconstructed historical order-book fills.

## Data integrity

- Use Binance Spot public endpoints for the spot strategy.
- Remove duplicate candle open times deterministically.
- Report expected bars, unique bars, missing bars and coverage.
- Fail closed if historical coverage is below 99.5%.
- Use only closed candles in indicator calculations.
- Never insert current order-book or liquidation snapshots into historical candles.
- Keep exchange/source labels attached to every external observation.

## AI boundaries

- AI commentary is optional and descriptive.
- AI confidence is not a calibrated probability.
- AI cannot set authoritative position sizes, balances, fills, stop rules or risk limits.
- AI cannot override WAIT, data-quality failures or the LONG-only spot policy.
- Missing, stale or contradictory provider values must be stated, not guessed.

## Persistence and operations

- The paper ledger is browser-local and not synchronized across devices.
- The browser must remain open for the current polling loop; it is not a 24/7 monitoring service.
- A new spot ledger key prevents old Futures-era positions from being imported.
- LocalStorage clearing resets paper history. Export important reports before clearing browser data.
- Rate limits, hosting quotas and free-tier limits may interrupt optional services. Do not claim guaranteed uptime.

These controls reduce avoidable simulation errors; they do not establish profitability or guarantee a 95% win rate.
