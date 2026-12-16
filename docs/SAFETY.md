# Safety and Trading Controls

## Non-negotiable limits

- The trading engine is paper-trading only. Paper automation starts OFF and requires an explicit dashboard action.
- No real order placement, cancellation, leverage-setting, transfer or withdrawal endpoint is implemented.
- Optional Binance private-account access is strictly read-only and uses server-side credentials only; it does not enable live trading.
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
- Net reward/risk after estimated fees and slippage is below 2.0.
- AI output fails schema validation or conflicts with deterministic checks.

## Initial paper defaults

- Starting simulated balance: 100 USDT.
- Per-trade risk: 0.5% of current simulated equity.
- Daily stop: 1.5% of session-start simulated equity.
- Simulation leverage cap: 3x.
- Minimum net reward/risk: 2.0 after estimated fees and slippage.
- Estimated fees: 0.04% per fill; estimated slippage: 0.02% per fill (simulation assumptions only).
- No averaging down.
- No martingale.
- No duplicate position for the same strategy/symbol/timeframe.

- The paper engine uses closed 5m candles and conservative stop-first handling when stop and target are touched in the same candle.
- Historical backtest entries are filled at the next 5m open; risk sizing includes estimated adverse entry/stop slippage and both-side fees.
- A stop gap is filled at the worse candle open when the market opens beyond the stop, plus adverse slippage. Target fills remain at their limit level in the historical model.
- Backtest reports break down outcomes by symbol, direction, exit reason and signal-score band.
- TP1 closes half and moves the remaining stop to entry; TP2 closes the remainder.
- The browser must remain open for the 30-second refresh loop. Browser-local storage is not a durable server ledger.

These are test defaults, not evidence of profitability.

## AI output

AI confidence scores are descriptive model outputs, not calibrated probabilities. Never use them as standalone authorization to trade.

## Audit trail

Record timestamps, data snapshot identifiers, strategy version, model id, AI output, validation results, simulated fills, fees, slippage, exit reason and PnL. Never record credentials.

## Derivatives and liquidation-crowding research

- Historical derivatives-aware tests may use Binance public OI statistics, funding history, taker buy/sell volume and global long/short account ratio.
- Derivatives observations must be joined as-of the decision timestamp. Taker-volume rows are available only after their documented period has completed; future rows must never be used.
- The filter classifies a crowded-side risk proxy from rising OI plus funding and global account-ratio agreement. It is not an observed liquidation-price map.
- Do not infer exact future liquidation prices or dollar amounts from OI, funding or account ratios alone. Historical per-account leverage and liquidation prices are not present in those public aggregate endpoints.
- Current liquidation totals, public order-book snapshots and market-wide aggregations must not be inserted into historical candles. Record them prospectively for forward paper observation only.
- The enriched strategy must be compared to the technical baseline on identical candles, fees, slippage and risk limits. A higher result on one 30-day sample is not proof of an edge.

## Binance private account visibility (read-only)

- The optional adapter uses only signed GET USER_DATA endpoints: `/fapi/v3/balance` and `/fapi/v3/positionRisk`.
- It has no order placement, cancellation, leverage-setting, transfer or withdrawal implementation.
- Use a dedicated Binance API key with **Enable Reading** only. Do not enable Spot & Margin Trading, Futures Trading, withdrawals or transfers.
- Restrict the key to the deployment's verified static outbound IP where possible. Do not assume a hosting provider has a static egress IP without confirming it.
- Store `BINANCE_API_KEY`, `BINANCE_API_SECRET` and `BINANCE_ACCOUNT_ACCESS_TOKEN` only in the hosting provider's server-side secret manager. Never place them in GitHub, browser code, logs or chat.
- The app's separate access token is submitted to `POST /api/account/session`, which accepts same-origin requests only and sets a 15-minute HttpOnly, SameSite=Strict cookie. Session creation and logout reject missing, malformed, cross-origin, and (in production) non-HTTPS Origin headers. `GET /api/account/binance` requires the signed cookie and returns `Cache-Control: no-store`, including authorization and upstream-error responses. Login attempts are rate-limited per client IP.
- Keep the dashboard behind HTTPS. Never expose the app access token or Binance credentials to browser bundles beyond the short-lived login submission; credentials are never sent to Gemini.
- The adapter uses Binance server time and a 5-second `recvWindow` for signed requests.
- A successful response proves only that read-only account data can be fetched; it does not enable live trading or authorize an order.
