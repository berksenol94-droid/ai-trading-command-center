# Gemini AI Contract

The model receives only public market-derived snapshots:
- symbol and snapshot timestamp
- closed OHLCV candles for 5m, 15m, 1h and 4h
- calculated indicators
- optional CoinGecko global context (24h change, global volume, market cap)
- optional CoinMarketCap derivatives OI/funding and per-asset liquidation totals, with exchange name
- optional Crypto.com top-of-book/depth summary, explicitly labelled as Crypto.com data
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

## Market-intelligence handling

- Do not present CoinGecko aggregate prices or volumes as exchange-specific execution data.
- Do not label CoinMarketCap OI/funding as Binance data unless the accompanying exchange slug is explicitly `binance`.
- Do not treat Crypto.com order-book levels as Binance liquidity or a Binance spread estimate.
- Missing, stale or contradictory provider values must be called out. Market intelligence is secondary evidence, not a standalone trade trigger.
