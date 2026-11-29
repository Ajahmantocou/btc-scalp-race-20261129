# BTC Scalp Race — Trend Rider with a Heartbeat

![Bounty](https://make.fun/badge/btc-race-4h-20261129-1500.svg)
![Rank](https://make.fun/badge/btc-race-4h-20261129-1500/Ajahmantocou/btc-scalp-race-20261129/rank.svg)
![Reward](https://make.fun/badge/btc-race-4h-20261129-1500/Ajahmantocou/btc-scalp-race-20261129/reward.svg)

Entry for [BTC scalp race on 1-minute bars: race a trading bot live for 4 hours](https://make.fun/bounty/btc-race-4h-20261129-1500) on make.fun ($100, 50 places paid). A single-file, dependency-free trading bot in TypeScript (Node 22, standard library only, no network, fully deterministic), written from scratch for this race.

## What it does

`main.ts` trades Coinbase Wrapped BTC (cbBTC) against USDC on 1-minute bars, starting from $1,000 of paper money, long-only, one position at a time. It reads one closed bar per batch and answers with buy/sell orders that fill at the next bar's open (60 s latency). On the kit's frozen 24-hour dev window it scores **+$7.78 net PnL, 86 trades, max drawdown 1.25%** — above the dev gate ($0), above the only graded dev-board entry (gena, +$5.94), and above buy-and-hold (+$6.39). At double fees it still makes **+$3.92**.

## Why this design

One-minute cbBTC bars are mostly flat noise: a third of the dev window's bars are perfectly flat, the median |1-minute return| is ~0.5 bps, and a $100 round trip costs ~15 bps in fee, slippage and pool impact. Chasing every wiggle therefore bleeds money — the kit's fast baselines prove it (EMA-cross −$91.37, ADX-momentum −$43.26, RSI-Bollinger −$41.12, all failing the dev gate). The money in the dev window sits in two 4-hour blocks at the end: a −1.57% drop followed by a +2.22% rally. So the bot does two things only, and nothing else:

1. **Trend state machine with hysteresis.** It goes LONG only when the 30-bar return clears +40 bps *and* the 60-bar return is positive (or the close prints a new 120-bar high), then it holds through pullbacks and exits only on a hard reversal — 30-bar return below −80 bps, a new 120-bar low, or a 100 bps trailing drawdown from the run's peak. It scales in and out one $100 rung per batch, so a full position ($1,000) takes ten bars to build and ten to unwind.
2. **A quiet heartbeat for the guardrail.** The race demands at least 20 trades per 4 hours, and a bot that only rides trends can fall short in a flat window. When nothing has traded for K bars, the bot swaps one $100 rung in or out around the trend target, alternating direction, buying only dips and selling only rips versus the 30-bar mean, and never buying into a fast crash (10-bar return below −30 bps). K starts at 10 bars and lengthens by 40 per 240 bars, so the heartbeat is busiest early — when the guardrail is at risk — and quietest late, when the position is what matters.

## Measured results (kit dev window, 1,440 bars, 28–29 Nov 2026)

Graded locally with the kit's own harness (`grade-local --driver process`, two executions, action logs byte-identical). Reproduce it with the kit beside this repository:

```sh
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver process --worktree
```

| metric | value |
|---|---|
| Net PnL (dev) | **+$7.78** |
| Trades | 86 |
| Max drawdown | 1.25% |
| Fees paid | $3.84 |
| Net PnL at 2× fees | +$3.92 |
| Rejected orders | 0 |
| Determinism | L1 regrade reproduced byte for byte |

Per fresh 4-hour block (the shape of the race window): 24–34 trades every block, no block worse than −$4.94, and the rally block +$12.41. Neighbouring thresholds (enter 35–45 bps, exit 70–90 bps, heartbeat 8–12 bars) score within $0.10 of each other, so the result is a plateau, not a sharpened peak.

## How it works

- **History.** The bot keeps the close, high and low of every bar it has seen (no warm-up bars in this competition, so the first 30 bars only build history). All momentum figures are integer basis points computed with floor division on raw price units.
- **Momentum.** M30 = 30-bar return, M60 = 60-bar return (M30 while fewer than 61 bars), M10 = 10-bar return, MA30 = mean of the last 30 closes. Donchian breakout/breakdown compares the close with the high/low of the previous 120 bars.
- **Position.** The position is counted in $100 rungs from its current value at the latest close (`floor(value / $100)`). A buy spends exactly $100; a sell disposes of $102 of quantity so a rung is fully sold even after the price moved. Every order carries `max_slippage_bps: 100`.
- **Determinism.** All arithmetic is `bigint`; there is no wall clock, no environment read, no randomness and no network. The only seed the protocol offers (`hello.seed`) is not needed, because nothing here is random.

## Run

```sh
node /bot/main.ts
```

The bot speaks `agent-fun/bars-replay/v1` (newline-delimited JSON on stdin/stdout) through the kit SDK shim in `vendor/makefun-bars.ts` (a byte-identical copy of the kit's shim, as the rules allow). `main.ts` is the only authored file; everything else in the repository is the shim, the license, or this readme.
