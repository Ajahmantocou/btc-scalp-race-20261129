# Trend State Machine

The bot is organised as a state machine: at any moment it is in exactly one state, and it only changes state when defined transition conditions are met. This keeps behaviour deterministic — the same sequence of bars always produces the same sequence of decisions — and makes the logic easy to reason about and replay.

## States

- **FLAT** — no position. The bot watches the trend and waits for an entry condition.
- **LONG** — holding a position. The bot monitors the trend for an exit condition and otherwise holds, including through ordinary pullbacks.

## Transitions

- **FLAT to LONG** — enter when the trend confirms: the 30-bar move is strongly positive and the 60-bar move agrees, or price makes a fresh 120-bar high. Requiring agreement across timeframes filters out single-bar spikes.
- **LONG to FLAT** — exit when the trend condition that justified entry no longer holds. Entry and exit thresholds differ (hysteresis), so a price hovering near one level does not flip the bot in and out repeatedly, paying fees each time.

## Heartbeat

Alongside the trend logic, a heartbeat keeps the bot active enough to satisfy the minimum activity guardrail (at least 20 trades per 4 hours) even when the market is flat and the trend state would otherwise sit idle. Heartbeat trades are deliberately small and separate from trend entries, so meeting the activity requirement does not distort the main strategy's position sizing.

## Stale data handling

Decisions are only as good as the bars behind them. If market data stops arriving, arrives late, or contains gaps and repeated flat bars, the bot should treat the feed as stale: make no new entries on old prices, and do not mistake a frozen feed for a calm market. When fresh bars resume, the state machine re-evaluates from the current state using the new data, rather than replaying decisions it would have made on the missing bars.
