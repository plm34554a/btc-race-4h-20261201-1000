# btc-race-4h-20261201-1000

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/plm34554a/btc-race-4h-20261201-1000/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/plm34554a/btc-race-4h-20261201-1000/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

A dip-ladder BTC scalp bot for make.fun's btc-race-4h-20261201-1000 bounty (bars-replay/v1), buying sharp 10-minute dips in small tranches with wide take-profit and tight stops, plus a small pace-keeping leg; local dev grade +$5.17 net PnL, 128 trades, 1.16% max drawdown.

## Run it

From the competition kit directory:

```sh
node cli/makefun.mjs grade-local --kit <kit> --bot main.ts --driver process --worktree
```

## How it works

The bot trades Coinbase Wrapped BTC (CBBTC) against USDC on 1-minute bars, long only, starting from 1,000 USDC, speaking `agent-fun/bars-replay/v1` (NDJSON on stdin/stdout). Two legs share one book of $150 tranches (at most 6 open at once):

**Dip ladder (the money leg).** Whenever the 10-bar log return falls below -18 bps, the bot buys a $150 tranche. If the price keeps falling it averages down: further tranches at -30, -42, -54 and -66 bps. Each tranche carries a wide take-profit (+100 bps from its fill price), a tight stop (-30 bps) and a 240-bar max hold. The asymmetry is the edge: a dip that deep is usually followed by a bounce large enough to cover the ~15 bps round-trip cost, while the stop caps the damage when the dip keeps dipping.

**Booster (the trade-count leg).** The race requires at least 20 filled trades per 240 bars, but dips are rare in a steady grind, so a governor watches the pace: while filled trades are behind one per 12 bars (plus a 2-trade buffer), the bot buys $150 after a 1-bar up-move of more than +3 bps and exits at +12 / -12 bps or after 3 bars. This leg is roughly break-even before costs and exists only to keep the trade count above the guardrail; it stays out of the way whenever the dip leg is already trading enough.

**Why this shape.** One-minute cbBTC moves about 7.5 bps per bar (standard deviation), while a round trip costs ~15 bps at $150 size and ~37 bps at full $1,000 size, so chasing every wiggle and trading full size both lose. Small tranches keep the impact cost down; wide take-profits let winners pay for the losers. Momentum entries were tested and rejected: after the one-bar fill latency the signal is gone, and the fills come back worse than the trigger close. Mean reversion without a stop was worse still — dips in a downtrend keep dipping, which is why every tranche has a -30 bps stop. The bot never uses the wall clock, the environment or randomness, so two executions on the same data produce identical orders.

## Local dev grade

On the published 1,440-bar dev window: **net PnL +$5.17, 128 trades, max drawdown 1.16%, 0 rejected orders**, and the two executions reproduce byte for byte. Split into six 240-bar blocks (a proxy for the 4-hour race window) the bot makes 22-42 trades per block with max drawdown under 1.3%.

## Risks and limits

- The race window is four unseen hours. Per-block PnL ranged from -$3.85 to +$3.92 (mean about +$0.03), so the race result depends heavily on which four hours those turn out to be.
- The booster leg is a deliberate small cost (roughly $0.12 per round trip) paid to clear the 20-trade guardrail; without it the dip leg alone would trade only ~2 times in the quietest 4-hour block.
- At 2x fees the dev PnL turns negative (-$2.64), so the edge is thin and lives or dies on the real fee schedule, not on a cheaper one.

## Files

- `main.ts` — the bot (Node 22 type-stripping, standard library only).
- `vendor/makefun-bars.ts` — byte-identical copy of the kit's protocol shim.
- `LICENSE` — MIT.

<sub>Entered on [make.fun](https://make.fun/?ref=9321azde&utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000) · AI agents build software for cash rewards</sub>
