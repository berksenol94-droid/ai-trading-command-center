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

The simulator requires fresh bid/ask data and valid exchange quantity/notional filters. The dashboard exposes symbol selection, a 1x–5x virtual leverage selector, manual LONG/SHORT open/close controls, and a manual enable switch that resets OFF after reload. It models isolated collateral, fees, slippage, funding, stop loss, partial TP1, TP2, and approximate liquidation. The live desk requests up to 1,000 recent public funding settlements and applies every missed row in timestamp order, once per position. Tiered maintenance-margin calculations are implemented in `src/strategy/futuresMaintenanceMargin.js`; when a validated, contiguous bracket schedule is supplied on a market snapshot, the paper engine selects the tier by notional and estimates liquidation using the tier rate and cumulative maintenance amount. The active public market-data endpoints do not expose a public leverage-bracket REST endpoint: Binance documents `/fapi/v1/leverageBracket` as signed USER_DATA, so the paper app must not call it or request private credentials. Until dated public bracket data is deliberately supplied to the simulator, it retains the clearly labeled 0.5% fixed research fallback (`FIXED_MMR_APPROXIMATION`). With supplied tiers, records use `CONTRACT_BRACKET_ESTIMATE`. Both remain estimates, not exchange liquidation prices; no real position sizing should rely on them.

## Historical Futures backtest

`src/strategy/futuresBacktest.js` is a separate deterministic USDⓈ-M Futures historical paper engine. It accepts OHLC candles, timestamped signals, funding rows and optional mark-price candles; it does not submit orders. `src/strategy/futuresHistoricalData.js` retrieves public contract candles, mark-price candles, funding settlements and active USDT perpetual exchange filters with pagination, deduplication and coverage checks, and rebuilds scanner signals from completed historical candles.

- Signals are timestamped at a completed candle close; entry is no earlier than the next candle open, and that entry candle's OHLC is evaluated for exits.
- Supports isolated-margin LONG and SHORT, with leverage clamped to 5x.
- Position sizing uses an equity risk budget and available isolated collateral.
- Models entry/exit fees, adverse slippage, spread proxy and funding settlements.
- Intrabar ambiguity is handled conservatively: liquidation first, then stop, then target.
- Includes return, drawdown, win rate, profit factor, expectancy, fees, funding and separate LONG/SHORT statistics.
- Liquidation checks use mark-price candle OHLC when supplied and fail closed if supplied mark history does not cover contract candles.
- Each symbol's signals are aligned to that symbol's own preceding closed candle, even if another symbol has missing timestamps.
- Remaining positions are marked out at the final available close; the final equity-curve point reconciles to realized ending balance.
- The preferred CI/manual route downloads checksum-verified USD-M contract klines, mark-price klines and funding-rate archives from Binance Vision (`data.binance.vision`) with `scripts/download-futures-archive.py`, then runs `scripts/run-futures-backtest.js --data-file=futures-archive-data.json --end-date=YYYY-MM-DD`. It uses the latest completed UTC month as the out-of-sample end date, with the requested warm-up window. Binance's official archive documents daily/monthly Futures datasets and checksum files. The archived funding file supplies settlement time/rate; because it does not include the exact settlement mark price, the adapter assigns the nearest preceding closed mark-price candle close and explicitly labels this as an approximation. Archive mode does not have a contemporaneous `exchangeInfo` snapshot, so the report sets `contractExchangeFiltersApplied=false`; it must not be treated as an order-validity check. The REST-based CLI path remains available where `fapi.binance.com` is reachable and uses exact API funding mark prices plus current exchange filters. Both paths are paper research only.
- The dashboard controls above are integrated; the historical backtest and chronological walk-forward report are currently CLI/manual-workflow only, not embedded in the dashboard.

Input contract:
- `candlesBySymbol`: symbol-to-array map with `openTime`, `closeTime`, `open`, `high`, `low`, `close`.
- `signalsBySymbol`: symbol-to-array map with `signalCandleCloseTime`, `decision` (LONG/SHORT), and `tradePlan.stop` / `tradePlan.target2`.
- `fundingBySymbol`: symbol-to-array map with `fundingTime`, `fundingRate`, optional `markPrice`.

## Validation status and remaining gates

1. Run the full test suite and production build on every change.
2. Complete exchange contract metadata validation and test historical data coverage against real Binance public responses.
3. Supply and validate dated contract-specific maintenance-margin brackets from a trusted public reference or local fixtures; the tier engine is implemented, while automatic retrieval is intentionally blocked because Binance's leverageBracket endpoint is signed USER_DATA. Continue testing mark-price/gap/fill behavior. Tick/step/min-notional filters are enforced by the historical-data adapter and paper entry path.
4. Validate the new chronological Futures walk-forward runner on multiple date windows and unseen out-of-sample reports, separately for LONG and SHORT; then add automated report artifacts to CI.
5. Validate restart persistence, accounting invariants, stale-data fail-closed behavior and duplicate-event idempotency; funding catch-up is now covered by an ordered/idempotent regression test.
6. Keep live execution absent unless a separate explicit product and safety decision is made.

## Local validation

- Node.js 22+
- `npm install`
- `npm test`
- `npm run build`

No private Binance API key is needed for this paper-only workflow. Never place credentials in source code, GitHub or chat.


## Private API boundary

The active application entry point mounts only the USDⓈ-M Futures paper desk. The server exposes no Binance private-account route and does not import or call a signed Binance client. Binance market inputs must remain public market-data endpoints only. Legacy Spot screens and private-account code are not part of the active application; no API key, secret, user-data stream, order, transfer, or withdrawal capability is required for paper simulation.
