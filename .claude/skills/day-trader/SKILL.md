---
name: day-trader
description: Crypto day-trading workflow router for this repository. Use when scanning BTCUSDT, ETHUSDT or SOLUSDT, preparing LONG/SHORT setups, checking risk, sizing paper positions, reviewing exits or evaluating the existing backtest.
---

# Day Trader — Crypto adaptation

This project is a Binance USDⓈ-M public-market-data analysis dashboard. This skill pack adapts the workflow ideas of [Jakeschincariol/day-trader-skill](https://github.com/Jakeschincariol/day-trader-skill) to this repository; it is not a direct installation of its US-equity scripts.

## Non-negotiable project boundaries

- Use only the repository's existing Binance USDⓈ-M public market-data path and its labelled secondary providers.
- Supported symbols are BTCUSDT, ETHUSDT and SOLUSDT unless the application itself is extended and tested.
- Respect the project's 4h regime, 1h confirmation, 15m setup and 5m entry hierarchy. Use completed candles only.
- Use the existing deterministic strategy, risk validator, paper ledger and 30-day backtest as the sources of truth. Do not invent endpoints, data fields, balances, fills or performance.
- Secondary-provider data must retain its venue/source label. Never describe Crypto.com depth as Binance depth or non-Binance OI/funding as Binance data.
- This application is analysis and paper trading only. It has no private Binance account connection or real order execution. Never attempt to place a live order.
- Paper defaults and safety limits in docs/SAFETY.md are authoritative. Do not silently loosen them.
- AI confidence is not a calibrated probability and is never trade authorization.

## Workflow

1. Read the current market snapshot from the running app's existing `/api/market` route and optional context from `/api/intelligence`. If the app is not running or the data is stale, stop and say so.
2. Route the task to the relevant specialist skill: trader-scanner, trader-entry, trader-exit, trader-risk, trader-budget or trader-timemachine.
3. Keep LONG and SHORT analysis symmetrical. If evidence is mixed, return WAIT.
4. State timestamp, symbol, timeframe, data-source labels, invalidation and key risks.
5. For performance claims, use the existing after-cost backtest and paper ledger only. Distinguish in-sample from out-of-sample evidence.
6. Never convert a proposed setup into an order. The current product does not support real execution.

## Source adaptation

The upstream Day Trader project is primarily for US-listed stocks and uses Yahoo/Nasdaq/SEC/House Clerk data. Its US-market universe scanner, Pelosi tracker, SEC earnings analyst, US session opening-range rules and Alpaca broker connector are not applicable here without separate engineering and validation. Do not run or transplant those components into this crypto app.
