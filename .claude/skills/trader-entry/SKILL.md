---
name: trader-entry
description: Evaluate a crypto setup's entry trigger using completed Binance USD-M candles and the app's multi-timeframe hierarchy.
---

# Entry Evaluator

- Require a valid current snapshot and closed 5m trigger candle.
- Confirm the 4h regime, 1h direction and 15m setup before discussing a 5m entry.
- Never call an entry early from an unfinished candle.
- Present entry zone as a proposal only, with trigger, invalidation and reasons to skip.
- If spread, source freshness or candle completeness fails project safety checks, return WAIT.
- Do not use the upstream stock skill's US opening-bell or opening-range rules.
- Do not place or simulate an entry yourself; the existing paper engine owns simulated fills.
