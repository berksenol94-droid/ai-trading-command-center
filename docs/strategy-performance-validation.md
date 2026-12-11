# Strategy Performance Validation Framework

## Purpose

Improve the paper strategy using reproducible evidence. A 90% win rate is an aspirational research target, not a promised or assumed result. The optimization objective is positive net equity growth after trading costs while controlling drawdown and tail risk.

## Current implementation facts

- The scanner is a deterministic technical score, not a calibrated probability model.
- The scanner requires 4h, 1h and 15m directional alignment; 5m contributes to the score. MACD, VWAP and RSI contribute additional points.
- The default score threshold is 65. The score must never be displayed or described as a win probability.
- The backtest uses closed candles, enters at the next 5m candle open, models fees and slippage, and resolves same-candle stop/target conflicts stop-first.
- The current backtest defaults include 0.5% equity risk per trade, 1.5% daily loss limit, 20x maximum notional leverage, 0.04% fee per side, 0.02% slippage per side, and minimum net reward/risk of 2.
- The paper engine is paper-only. It does not establish live execution quality or exchange liquidation behavior.

## Required scorecard

Every experiment must report, at minimum:

1. Closed trade count and exposure/time-in-market.
2. Win rate, average win, average loss, payoff ratio and expectancy per trade.
3. Profit factor and net return after fees, slippage and (when data is available) funding.
4. Maximum peak-to-trough drawdown, longest losing streak and recovery factor.
5. LONG and SHORT results separately; BTC, ETH and SOL separately.
6. Results by score band (65-74, 75-84, 85-100), market regime and calendar period.
7. Data coverage, rejected/incomplete observations and all parameter settings.

A high win rate with negative expectancy, poor profit factor or unacceptable drawdown is a failed experiment.

## Experiment protocol

### 1. Freeze a baseline

Record the exact commit SHA, data window, symbols, candle count, settings and test output before changing strategy logic. Do not overwrite baseline results.

### 2. Parameter sweep without look-ahead

Evaluate score thresholds 65, 70, 75, 80 and 85 using identical candles and cost assumptions. Keep all other settings fixed. Compare both trade count and net performance; do not select a threshold solely by win rate.

### 3. Ablation tests

Change one component at a time:
- Remove or retain 5m trend contribution.
- Remove or retain MACD confirmation.
- Remove or retain VWAP confirmation.
- Remove or retain RSI confirmation.
- Compare derivatives confirmation enabled, disabled and data-incomplete (incomplete must not be treated as confirmation).

### 4. Out-of-sample validation

Use chronological splits, never random shuffling:
- Earlier period: parameter development.
- Following period: validation and selection.
- Latest untouched period: final holdout.
- Repeat as walk-forward windows. Do not tune on the final holdout.

### 5. Robustness checks

Repeat across trending, ranging and high-volatility periods; vary fee and slippage assumptions; test missing candles and stale derivatives data. A result that disappears under modestly worse costs is not robust.

### 6. Promotion gate

A strategy change remains research-only until:
- Unit tests and build pass.
- No look-ahead or candle alignment defect is found.
- Out-of-sample net expectancy is positive after modeled costs.
- Drawdown and risk limits meet predeclared bounds.
- Performance is not dependent on one symbol, one side or a short date window.
- Paper forward-test results are recorded separately from historical backtests.

## Risk and execution caveats

- A 20x notional cap is not a liquidation simulator. Do not infer liquidation prices or safety from leverage alone.
- Funding, maintenance margin tiers, mark-price liquidation, partial fills, spread, exchange filters and outages must be modeled or explicitly marked unavailable.
- Averaging down / adding to a losing position is a separate strategy and must not be mixed into baseline results. It requires position-level margin, weighted-average entry, add limits, liquidation and total-capital modeling before evaluation.
- Do not connect live trading or enable real orders as part of this research branch.

## Reporting language

Use "historical simulation", "paper result" and "observed win rate". Never call a score a probability, never claim a guaranteed return, and never claim a 90% success rate without a sufficiently large, independently validated out-of-sample sample.
