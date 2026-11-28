import simJson from "../data/sim.json";

/**
 * Where a default number comes from: a URL or a short citation
 * (e.g. "Brendan Gregg, Systems Performance 2e, ch. 6").
 */
export type Source = string;

/**
 * A numeric default together with its citation. Every default number in
 * Uptown's content is stored in this shape, so the engine never needs magic
 * numbers.
 */
export interface Sourced<T = number> {
  readonly value: T;
  readonly source: Source;
}

/** Defaults for the simulation engine itself (not for any component). */
export interface SimDefaults {
  /** Fixed simulation steps per simulated second. */
  readonly ticksPerSecond: Sourced<number>;
}

export const simDefaults: SimDefaults = simJson;
