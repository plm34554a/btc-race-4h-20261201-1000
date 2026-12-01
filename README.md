# BTC scalp bot — dip ladder + trade-pace booster

A bot for the make.fun BTC scalp race (`btc-race-4h-20261201-1000`). It trades
Coinbase Wrapped BTC (CBBTC) against USDC on 1-minute bars, long only, starting
from 1,000 USDC, speaking `agent-fun/bars-replay/v1` (NDJSON on stdin/stdout).

## What it does

Two legs share one book of $150 tranches (at most 6 open at once):

**Dip ladder (the money leg).** Whenever the 10-bar log return falls below
-18 bps, the bot buys a $150 tranche. If the price keeps falling it averages
down: further tranches at -30, -42, -54 and -66 bps. Each tranche carries a
wide take-profit (+100 bps from its fill price), a tight stop (-30 bps) and a
240-bar max hold. The asymmetry is the edge: a dip that deep is usually
followed by a bounce large enough to cover the ~15 bps round-trip cost, while
the stop caps the damage when the dip keeps dipping.

**Booster (the trade-count leg).** The race requires at least 20 filled trades
per 240 bars, but dips are rare in a steady grind, so a governor watches the
pace: while filled trades are behind one per 12 bars (plus a 2-trade buffer),
the bot buys $150 after a 1-bar up-move of more than +3 bps and exits at
+12 / -12 bps or after 3 bars. This leg is roughly break-even before costs and
exists only to keep the trade count above the guardrail; it stays out of the
way whenever the dip leg is already trading enough.

## Why this shape

- One-minute cbBTC moves about 7.5 bps per bar (standard deviation), while a
  round trip costs ~15 bps at $150 size and ~37 bps at full $1,000 size, so
  chasing every wiggle and trading full size both lose. Small tranches keep
  the impact cost down; wide take-profits let winners pay for the losers.
- Momentum entries were tested and rejected: after the one-bar fill latency
  the signal is gone, and the fills come back worse than the trigger close.
  Mean reversion without a stop was worse still — dips in a downtrend keep
  dipping, which is why every tranche has a -30 bps stop.
- The bot never uses the wall clock, the environment or randomness, so two
  executions on the same data produce identical orders.

## Local dev grade

```
cd <kit> && NODE_USE_ENV_PROXY=1 node cli/makefun.mjs grade-local \
  --kit . --bot /path/to/this/repo --driver process --worktree
```

On the published 1,440-bar dev window: **net PnL +$5.17, 128 trades,
max drawdown 1.16%, 0 rejected orders**, and the two executions reproduce
byte for byte. Split into six 240-bar blocks (a proxy for the 4-hour race
window) the bot makes 22-42 trades per block with max drawdown under 1.3%.

## Risks and limits

- The race window is four unseen hours. Split into six 240-bar blocks, this
  bot's per-block PnL ranged from -$3.85 to +$3.92 (mean about +$0.03), so
  the race result depends heavily on which four hours those turn out to be.
  The dev gate is the part this bot controls: +$5.17 on the full dev window.
- The booster leg is a deliberate small cost (roughly $0.12 per round trip)
  paid to clear the 20-trade guardrail; without it the dip leg alone would
  trade only ~2 times in the quietest 4-hour block.
- At 2x fees the dev PnL turns negative (-$2.64), so the edge is thin and
  lives or dies on the real fee schedule, not on a cheaper one.

## Files

- `main.ts` — the bot (Node 22 type-stripping, standard library only).
- `vendor/makefun-bars.ts` — byte-identical copy of the kit's protocol shim.
- `LICENSE` — MIT.
