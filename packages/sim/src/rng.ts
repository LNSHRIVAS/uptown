// Seeded pseudo-random number generator for the simulation.
//
// mulberry32 by Tommy Ettinger, as published in bryc/code "PRNGs.md"
// (https://github.com/bryc/code/blob/master/jshash/PRNGs.md#mulberry32).
// It has a 32-bit state, passes gjrand at 2^32 outputs and is a few lines of
// integer math, which is plenty for gameplay randomness.
//
// The API is functional: the state is a plain number and every draw returns
// the value together with the next state. Nothing is mutated, so a sim state
// that holds an RngState can be saved, copied and replayed exactly.

/** The full state of the generator: an unsigned 32-bit integer. */
export type RngState = number;

/** A drawn value and the generator state to use for the next draw. */
export interface RngDraw {
  readonly value: number;
  readonly state: RngState;
}

// mulberry32's Weyl-sequence increment, part of the algorithm's definition.
const INCREMENT = 0x6d2b79f5;
const TWO_POW_32 = 2 ** 32;

/** Creates a generator state from a seed. Any finite number works; it is reduced to 32 bits. */
export function createRng(seed: number): RngState {
  if (!Number.isFinite(seed)) {
    throw new RangeError(`RNG seed must be a finite number, got ${seed}`);
  }
  return Math.trunc(seed) >>> 0;
}

/** Draws a uniform unsigned 32-bit integer. */
export function nextUint32(state: RngState): RngDraw {
  const next = (state + INCREMENT) >>> 0;
  let t = next;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return { value: (t ^ (t >>> 14)) >>> 0, state: next };
}

/** Draws a uniform float in [0, 1). */
export function nextFloat(state: RngState): RngDraw {
  const draw = nextUint32(state);
  return { value: draw.value / TWO_POW_32, state: draw.state };
}
