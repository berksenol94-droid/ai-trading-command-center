# Gemini AI Contract

The model receives only public market-derived snapshots:
- symbol and snapshot timestamp
- closed OHLCV candles for 5m, 15m, 1h and 4h
- calculated indicators
- support/resistance zones and pivot evidence
- spread and public order-book summary if fresh
- market regime and data-quality flags

Expected JSON:
{
  "decision": "LONG | SHORT | WAIT",
  "symbol": "BTCUSDT",
  "timeframe": "5m | 15m",
  "regime": "TRENDING_UP | TRENDING_DOWN | RANGE | VOLATILE | UNKNOWN",
  "entry_zone": {"low": 0, "high": 0},
  "stop_loss": 0,
  "take_profits": [0, 0, 0],
  "invalidation": ["..."],
  "evidence": ["..."],
  "risks": ["..."],
  "confidence": 0
}

Validation:
- Reject unknown fields if strict mode is enabled.
- Reject prices <= 0 or non-finite values.
- LONG: stop below entry; targets above entry.
- SHORT: stop above entry; targets below entry.
- WAIT must not contain an executable entry.
- The local engine recomputes quantity, fees, slippage, risk/reward and daily loss.
- The model must not claim access to private account data or execute orders.
