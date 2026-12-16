---
name: trader-exit
description: Review proposed crypto stop-loss, take-profit and invalidation levels under this project's risk policy.
---

# Exit Planner

- Work from the proposed setup and actual market snapshot; do not invent prices.
- For LONG, stop must be below entry and targets above; for SHORT, stop above entry and targets below.
- Explain structural invalidation and whether the proposed reward/risk remains at least 2.0 net of estimated fees and slippage.
- Use ATR and existing support/resistance evidence as context, not as automatic guarantees.
- Respect existing TP1 partial-close and stop-to-entry behavior.
- Never widen a stop to rescue a losing position or recommend averaging down/martingale.
- If a valid stop cannot be defined, return WAIT.
