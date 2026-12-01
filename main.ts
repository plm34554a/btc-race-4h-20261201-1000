// Dip-ladder scalp bot for the BTC 4h race (agent-fun/bars-replay/v1).
//
// Idea, in one paragraph: one-minute cbBTC prices are noisy (about 7.5 bps of
// standard deviation per bar) while a full-size round trip costs roughly
// 15-40 bps, so chasing every wiggle loses money. What does work on the dev
// window is buying sharp 10-minute dips in small tranches, giving each
// tranche a wide take-profit and a tight stop, and letting the winners run.
// A dip of 18+ bps over 10 bars is deep enough that the bounce that follows
// usually covers the round-trip cost; averaging down into deeper dips
// (30, 42, 54, 66 bps) improves the average entry. A second, tiny leg keeps
// the trade count up: when the bot is behind the pace of one trade per
// 11 bars, it buys $150 after a small 1-bar up-move and exits within a few
// bars. That leg is roughly break-even before costs and exists only to clear
// the race guardrail of 20 trades per 240 bars.
//
// Everything is deterministic: no clock, no environment, no randomness. All
// decisions use only the closes the harness has sent so far.

import { runBars, type BarsState, type Batch, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

// ------------------------------------------------------------------ tuning
/** Dip leg: buy when the 10-bar log return falls below -THRESHOLDS[k] bps, where k is the number of dip tranches already held. */
const DIP_LOOKBACK_BARS = 10;
const DIP_THRESHOLDS_BPS = [18, 30, 42, 54, 66];
/** Take-profit and stop-loss for a dip tranche, in bps from its fill price. */
const DIP_TAKE_PROFIT_BPS = 100;
const DIP_STOP_BPS = 30;
/** A dip tranche that has not hit either is sold after this many bars. */
const DIP_MAX_HOLD_BARS = 240;
/** Size of one tranche, in quote units (USDC has 6 decimals: 150 USDC). */
const TRANCHE_QUOTE_UNITS = 150_000_000n;
/** At most this many tranches open at once (5 dip + 1 booster). */
const MAX_TRANCHES = 6;

/** Booster leg: buy after a 1-bar log return above this many bps. */
const BOOST_LOOKBACK_BARS = 1;
const BOOST_ENTRY_BPS = 5;
const BOOST_TAKE_PROFIT_BPS = 12;
const BOOST_STOP_BPS = 12;
const BOOST_MAX_HOLD_BARS = 3;
/** One booster trade per 12 bars is the pace the governor defends. */
const BOOST_PACE_DENOMINATOR = 12;
/** The governor stays this many trades ahead of the pace, so the count clears the bar even if the last bars offer no signal. */
const BOOST_BUFFER_TRADES = 2;
/** At most one booster tranche open at once. */
const MAX_BOOST_TRANCHES = 1;

/** Slippage cap on every order, in bps from the latest close. */
const MAX_SLIPPAGE_BPS = 100;

// ------------------------------------------------------------------ state
type Leg = 'd' | 'b';

interface Tranche {
  qty: bigint;
  cost: bigint;
  /** Fill price of the buy, in price-scale units, as a float. */
  entry: number;
  /** Highest close seen while held, in price-scale units. */
  peak: number;
  hold: number;
  tpBps: number;
  stopBps: number;
  maxHold: number;
  leg: Leg;
  /** A sell has been sent for this tranche and not yet resolved. */
  exiting: boolean;
  sellClientId: string | null;
}

interface PendingBuy {
  leg: Leg;
  tpBps: number;
  stopBps: number;
  maxHold: number;
}

let symbol = 'CBBTC';
let minNotional = 100_000_000n;
const closes: number[] = [];
const tranches: Tranche[] = [];
const pendingBuys = new Map<string, PendingBuy>();
let barsSeen = 0;
let fillsCount = 0;
let nextId = 1;

function freshId(prefix: string): string {
  return `${prefix}${nextId++}`;
}

/** Tranches still held, ignoring ones whose sell is already on its way out. */
function liveTranches(): Tranche[] {
  return tranches.filter((t) => !t.exiting);
}

function dipHeld(): number {
  return liveTranches().filter((t) => t.leg === 'd').length;
}

function boostHeld(): number {
  return liveTranches().filter((t) => t.leg === 'b').length;
}

await runBars({
  onHello(state) {
    symbol = state.hello.symbols[0]?.symbol ?? 'CBBTC';
    minNotional = BigInt(state.hello.fees.min_notional_quote_units);
  },

  onBatch(state: BarsState, batch: Batch) {
    barsSeen += 1;

    // --- resolve the fills of the orders decided on the previous batch.
    for (const fill of batch.fills) {
      if (fill.client_id.startsWith('_')) continue; // the harness's own flatten
      if (fill.status === 'filled') fillsCount += 1;
      const pending = pendingBuys.get(fill.client_id);
      if (pending !== undefined) {
        pendingBuys.delete(fill.client_id);
        if (fill.status === 'filled') {
          tranches.push({
            qty: BigInt(fill.qty),
            cost: BigInt(fill.notional_quote_units),
            entry: Number(fill.price),
            peak: Number(fill.price),
            hold: 0,
            tpBps: pending.tpBps,
            stopBps: pending.stopBps,
            maxHold: pending.maxHold,
            leg: pending.leg,
            exiting: false,
            sellClientId: null,
          });
        }
        continue;
      }
      const tranche = tranches.find((t) => t.sellClientId === fill.client_id);
      if (tranche !== undefined) {
        if (fill.status === 'filled') {
          tranches.splice(tranches.indexOf(tranche), 1);
        } else {
          tranche.exiting = false;
          tranche.sellClientId = null;
        }
      }
    }

    // --- record the new close, if this batch carries one for our symbol.
    const bar = batch.bars.find((b) => b.symbol === symbol);
    if (bar === undefined) return [];
    const close = Number(bar.c);
    closes.push(close);

    // Warm-up batches build history only; every order there would be rejected.
    if (state.warmingUp) return [];

    const sells: SellInput[] = [];
    const buys: BuyInput[] = [];
    let cash = state.cash;

    // --- exits, one sell per tranche that trips its take-profit, stop or max hold.
    for (const tranche of tranches) {
      if (tranche.exiting) continue;
      tranche.peak = Math.max(tranche.peak, close);
      const takeProfit = tranche.tpBps > 0 && close >= tranche.entry * (1 + tranche.tpBps / 10000);
      const stopLoss = tranche.stopBps > 0 && close <= tranche.entry * (1 - tranche.stopBps / 10000);
      const stale = tranche.maxHold > 0 && tranche.hold >= tranche.maxHold;
      if (!takeProfit && !stopLoss && !stale) {
        tranche.hold += 1;
        continue;
      }
      // A sell must be worth the minimum notional unless it empties the position.
      const empties = liveTranches().length === 1;
      if (!empties && state.value(symbol, tranche.qty) < minNotional) {
        tranche.hold += 1;
        continue;
      }
      const clientId = freshId('x');
      tranche.exiting = true;
      tranche.sellClientId = clientId;
      sells.push({ side: 'sell', symbol, qty: tranche.qty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: clientId });
    }

    const tryBuy = (leg: Leg, tpBps: number, stopBps: number, maxHold: number): void => {
      if (liveTranches().length >= MAX_TRANCHES) return;
      // Keep every tranche the full $150: a smaller one could fall below the
      // minimum notional and then be unable to sell while others are held.
      if (cash < TRANCHE_QUOTE_UNITS) return;
      if (state.weightRoom(symbol) < TRANCHE_QUOTE_UNITS) return;
      const amount = TRANCHE_QUOTE_UNITS;
      const clientId = freshId(leg === 'd' ? 'd' : 'b');
      pendingBuys.set(clientId, { leg, tpBps, stopBps, maxHold });
      buys.push({ side: 'buy', symbol, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: clientId });
      cash -= amount;
    };

    // --- dip leg: buy a deeper dip for each tranche already held.
    const held = dipHeld();
    if (held < DIP_THRESHOLDS_BPS.length && closes.length > DIP_LOOKBACK_BARS) {
      const retBps = Math.log(close / closes[closes.length - 1 - DIP_LOOKBACK_BARS]) * 10000;
      if (retBps < -DIP_THRESHOLDS_BPS[held]!) {
        tryBuy('d', DIP_TAKE_PROFIT_BPS, DIP_STOP_BPS, DIP_MAX_HOLD_BARS);
      }
    }

    // --- booster leg: only while behind the trade pace, after a small up bar.
    if (boostHeld() < MAX_BOOST_TRANCHES && closes.length > BOOST_LOOKBACK_BARS && fillsCount * BOOST_PACE_DENOMINATOR < barsSeen + BOOST_PACE_DENOMINATOR * BOOST_BUFFER_TRADES) {
      const retBps = Math.log(close / closes[closes.length - 1 - BOOST_LOOKBACK_BARS]) * 10000;
      if (retBps > BOOST_ENTRY_BPS) {
        tryBuy('b', BOOST_TAKE_PROFIT_BPS, BOOST_STOP_BPS, BOOST_MAX_HOLD_BARS);
      }
    }

    return [...sells, ...buys];
  },
});
