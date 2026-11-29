// BTC scalp bot for make.fun "BTC scalp race on 1-minute bars" (btc-race-4h-20261129-1500).
//
// Original design, written from scratch for this race. No baseline, house bot or
// public bot code is used anywhere; only the kit SDK shim (vendor/makefun-bars.ts,
// copied byte-identical, as the rules allow) is reused.
//
// Idea in one paragraph: one-minute cbBTC bars are mostly flat noise (median
// |1m return| ~0.5 bps, a third of bars perfectly flat), and a round trip costs
// ~15 bps on a $100 rung, so chasing every wiggle bleeds money. The bot therefore
// does two things only. (1) A trend state machine with hysteresis rides the rare
// real moves: it goes LONG only when the 30-bar return clears +40 bps *and* the
// 60-bar return is positive (or the close prints a new 120-bar high), and it
// stays LONG through pullbacks, exiting only on a hard reversal (30-bar return
// below -80 bps, a new 120-bar low, or a 100 bps trailing drawdown from the peak).
// (2) A quiet "heartbeat" keeps the trade count above the race guardrail (20
// trades per 4 h) without paying for it twice: when nothing has traded for K
// bars it swaps one $100 rung in or out around the trend target, alternating
// direction, buying only dips and selling only rips versus the 30-bar mean, and
// never buying into a fast crash. K starts at 10 bars and lengthens as the
// window runs, so the heartbeat is busiest early, when the guardrail is at risk,
// and quietest late, when the position is what matters.
//
// Everything is integer (bigint) arithmetic on raw price units, seeded by nothing
// but the bars themselves: no wall clock, no environment, no randomness, so two
// executions on the same data produce byte-identical action logs.

import { runBars, type BarsState, type Batch, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
// One rung is $100 (100_000_000 raw USDC units, quote_scale 6). A sell is sized
// at $102 of quantity so a rung is fully sold even after the price moved a little.
const RUNG = 100_000_000n;
const RUNG_SELL = 102_000_000n;
const MAX_SLIPPAGE_BPS = 100;
// Scales of the universe (from hello): price_scale 5, qty_scale 8, quote_scale 6.
const PRICE_SCALE = 5n;
const QTY_SCALE = 8n;
const QUOTE_SCALE = 6n;

// Tuned on the frozen 24 h dev window (offline replay, exact engine math):
// dev +$7.78, 86 trades, max drawdown 1.25%, +$4.14 at double fees, and every
// fresh 4 h block keeps 24-34 trades with no block worse than -$4.94. Neighbouring
// thresholds (enter 35-45, exit 70-90, K 8-12) score within $0.10, so the result
// is a plateau, not a sharpened peak.
const ENTER_M30_BPS = 40n; // enter LONG when 30-bar return clears this, with M60 > 0
const EXIT_M30_BPS = -80n; // exit LONG when 30-bar return falls below this
const TRAIL_BPS = 100n; // exit LONG on a 100 bps drawdown from the run's peak
const PROBE_GUARD_BPS = -30n; // never buy a rung while the 10-bar return is worse than this
const DONCHIAN_BARS = 120; // breakout / breakdown lookback
const HEARTBEAT_K0 = 10; // first heartbeat interval (bars); +40 per 240 bars after
const RIP_BPS = 5n; // heartbeat buys only below MA30 + 5 bps, sells only above MA30 - 5 bps
const TARGET_RUNGS = 10; // full position is 10 rungs = $1,000

/** Floor division for bigints (Python // semantics): TS `/` truncates toward zero. */
function floordiv(a: bigint, b: bigint): bigint {
  const q = a / b;
  if (a >= 0n || a % b === 0n) return q;
  return q - 1n;
}

/** Quantity of CBBTC worth `notional` raw USDC at `price` (raw, price_scale 5). */
function qtyForNotional(notional: bigint, price: bigint): bigint {
  return (notional * 10n ** (QTY_SCALE + PRICE_SCALE)) / (price * 10n ** QUOTE_SCALE);
}

// --- running state (bar history + the state machine) -------------------------
const closes: bigint[] = [];
const highs: bigint[] = [];
const lows: bigint[] = [];
let isLong = false;
let peak = 0n;
let phase = 1; // heartbeat direction alternates +1 / -1
let lastTradeSeq = -1_000_000_000; // any trade (scale or heartbeat) resets this

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    if (state.warmingUp) return [];
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return []; // a gap minute: trade on nothing, keep history clean
    const close = BigInt(bar.c);
    closes.push(close);
    highs.push(BigInt(bar.h));
    lows.push(BigInt(bar.l));
    const n = closes.length;
    const seq = state.seq;
    if (n < 31) return []; // need a 30-bar return before any decision

    const m30 = floordiv((close - closes[n - 31]!) * 10_000n, closes[n - 31]!);
    const m60 = n >= 61 ? floordiv((close - closes[n - 61]!) * 10_000n, closes[n - 61]!) : m30;
    const m10 = n >= 11 ? floordiv((close - closes[n - 11]!) * 10_000n, closes[n - 11]!) : 0n;
    let ma30 = 0n;
    for (let i = n - 30; i < n; i++) ma30 += closes[i]!;
    ma30 /= 30n;

    // Donchian breakout / breakdown on the previous 120 bars (current bar excluded).
    let brkUp = false;
    let brkDn = false;
    if (seq >= DONCHIAN_BARS) {
      let hi = highs[n - 1 - DONCHIAN_BARS]!;
      let lo = lows[n - 1 - DONCHIAN_BARS]!;
      for (let i = n - DONCHIAN_BARS; i < n - 1; i++) {
        if (highs[i]! > hi) hi = highs[i]!;
        if (lows[i]! < lo) lo = lows[i]!;
      }
      brkUp = close > hi;
      brkDn = close < lo;
    }

    // Trend state machine: strict entry, hard exit, hold through pullbacks.
    if (!isLong) {
      if ((m30 > ENTER_M30_BPS && m60 > 0n) || brkUp) {
        isLong = true;
        peak = close;
      }
    } else {
      if (close > peak) peak = close;
      const dd = floordiv((peak - close) * 10_000n, peak);
      if (m30 < EXIT_M30_BPS || brkDn || dd > TRAIL_BPS) isLong = false;
    }
    const target = isLong ? TARGET_RUNGS : 0;

    const pos = state.positions.get(SYMBOL);
    const qty = pos === undefined ? 0n : pos.qty;
    const posVal = qty === 0n ? 0n : state.value(SYMBOL, qty);
    const rungs = posVal / RUNG;
    const orders: OrderInput[] = [];

    // Scale one rung per batch toward the target.
    if (rungs < BigInt(target)) {
      if (state.cash >= RUNG) {
        orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: RUNG, max_slippage_bps: MAX_SLIPPAGE_BPS });
        lastTradeSeq = seq;
      }
    } else if (rungs > BigInt(target)) {
      const sellQty = qtyForNotional(RUNG_SELL, close);
      const q = sellQty < qty ? sellQty : qty;
      if (q > 0n) {
        orders.push({ side: 'sell', symbol: SYMBOL, qty: q, max_slippage_bps: MAX_SLIPPAGE_BPS });
        lastTradeSeq = seq;
      }
    }

    // Heartbeat: when quiet for K bars, swap one rung around the target, alternating
    // direction, biased to buy dips and sell rips. A skipped heartbeat does not reset
    // the timer, so the next bar retries with the flipped direction.
    if (orders.length === 0) {
      const k = HEARTBEAT_K0 + Math.floor(seq / 240) * 40;
      if (seq - lastTradeSeq >= k) {
        let hb = target + phase;
        if (hb < 0) hb = 0;
        if (hb > TARGET_RUNGS) hb = TARGET_RUNGS;
        phase = -phase;
        const dev = floordiv((close - ma30) * 10_000n, ma30);
        if (rungs < BigInt(hb) && state.cash >= RUNG) {
          if (m10 > PROBE_GUARD_BPS && dev < RIP_BPS) {
            orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: RUNG, max_slippage_bps: MAX_SLIPPAGE_BPS });
            lastTradeSeq = seq;
          }
        } else if (rungs > BigInt(hb)) {
          if (dev > -RIP_BPS) {
            const sellQty = qtyForNotional(RUNG_SELL, close);
            const q = sellQty < qty ? sellQty : qty;
            if (q > 0n) {
              orders.push({ side: 'sell', symbol: SYMBOL, qty: q, max_slippage_bps: MAX_SLIPPAGE_BPS });
              lastTradeSeq = seq;
            }
          }
        }
      }
    }
    return orders;
  },
});
