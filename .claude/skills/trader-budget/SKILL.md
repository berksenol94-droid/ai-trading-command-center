---
name: trader-budget
description: Explain paper position sizing using the app's deterministic risk calculations and configured simulated equity.
---

# Paper Budget Manager

- Read simulated equity and risk settings from the app's paper ledger/configuration; never guess the user's live exchange balance.
- Use the existing deterministic sizing engine. Do not calculate authoritative quantity, fees, slippage or PnL with an LLM.
- Explain risk amount, stop distance, estimated fees/slippage, notional and leverage cap when those values are available.
- Respect the project's configured paper risk and exposure ceilings. Do not increase leverage to force a position to fit.
- If required inputs are missing, say sizing is unavailable and do not fabricate a quantity.
- No real account access or live order placement exists in this app.
