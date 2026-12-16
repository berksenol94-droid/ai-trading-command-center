---
name: trader-risk
description: Apply the trading project's deterministic risk and safety rules to a proposed paper trade.
---

# Risk Gate

- Treat docs/SAFETY.md and the deterministic local validator as authoritative.
- Enforce the configured paper risk budget, daily loss lock, exposure cap, spread/data-quality checks and minimum 2.0 net reward/risk.
- Reject stale data, missing closed candles, invalid stop distance, unknown exchange constraints, invalid sizing or failed persistence.
- No averaging down, martingale or duplicate strategy/symbol/timeframe positions.
- Do not override a failed validator with AI judgement.
- Return PASS or BLOCK with the exact reasons. PASS means policy checks passed, not that a trade is profitable.
- This project is paper-only; never authorize or submit a live order.
