# Safety and Trading Controls

## Non-negotiable limits

- This project is paper trading only.
- No real order endpoints, signed Binance requests, transfers or withdrawals.
- Never store Binance API secrets in the app.
- Gemini API key is server-side only and read from GEMINI_API_KEY.
- Do not send private account data or API credentials to Gemini.
- Do not log secrets or full request headers.

## Fail-closed conditions

Block new simulated positions when:
- Market data is stale or disconnected.
- Any required timeframe lacks sufficient closed candles.
- Indicator input contains invalid values.
- Spread exceeds the configured threshold.
- Exchange filters or quantity/notional constraints are unknown.
- Stop distance is zero/invalid.
- Reward/risk after estimated fees and slippage is below policy.
- Daily loss limit has been reached.
- Local persistence is unavailable.
- AI output fails schema validation or conflicts with deterministic checks.

## Initial paper defaults

- Starting simulated balance: 100 USDT.
- Per-trade risk: 0.5% of current simulated equity.
- Daily stop: 1.5% of session-start simulated equity.
- Simulation leverage cap: 3x.
- Minimum gross reward/risk target: 2.0, evaluated after estimated fees/slippage.
- No averaging down.
- No martingale.
- No duplicate position for the same strategy/symbol/timeframe.

These are test defaults, not evidence of profitability.

## AI output

AI confidence scores are descriptive model outputs, not calibrated probabilities. Never use them as standalone authorization to trade.

## Audit trail

Record timestamps, data snapshot identifiers, strategy version, model id, AI output, validation results, simulated fills, fees, slippage, exit reason and PnL. Never record credentials.
