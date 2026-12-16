---
name: trader-scanner
description: Scan the app's supported crypto symbols for data-valid market setups. Use when asked to scan the market or find BTC, ETH or SOL opportunities.
---

# Crypto Market Scanner

- Scan only BTCUSDT, ETHUSDT and SOLUSDT through the existing app market snapshot.
- Summarize 4h regime, 1h directional confirmation, 15m setup and 5m closed-candle trigger.
- Compare LONG and SHORT conditions symmetrically; include WAIT when neither side has sufficient evidence.
- Report snapshot timestamp, candle-close timestamp, source labels, stale/missing timeframes and spread context.
- Do not claim to scan thousands of markets; the app currently supports three symbols.
- A setup match is not a buy/sell recommendation and must be rechecked before use.
- Do not add new indicators or score weights unless implemented and tested in the strategy engine.
