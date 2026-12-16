---
name: trader-timemachine
description: Evaluate crypto strategy performance with the repository's existing 30-day after-cost backtest and out-of-sample validation process.
---

# Crypto Strategy Replay

- Use the existing 30-day Binance USDⓈ-M backtest; do not run the upstream stock-only Yahoo 5-minute Monte Carlo script on crypto symbols.
- Compare technical baseline and derivatives-aware filter on identical candles, fees, slippage and risk assumptions.
- Report trade count, win rate, profit factor, drawdown, expectancy if available, and results by symbol/direction/score band.
- Check for look-ahead bias, closed-candle timing, next-candle entry fills, stop-first same-candle handling and adverse stop-gap fills.
- Current CoinGecko, CoinMarketCap rolling liquidation and Crypto.com depth snapshots must not be inserted into historical candles.
- A positive 30-day result is not proof of an edge. Require a later unseen period and forward paper observations before retaining a new filter.
- If the existing backtest cannot produce a requested statistic, state that it is unavailable rather than estimating it.
