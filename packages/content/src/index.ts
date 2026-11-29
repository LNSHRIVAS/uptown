import cacheJson from "../data/components/cache.json";
import databaseJson from "../data/components/database.json";
import loadBalancerJson from "../data/components/load-balancer.json";
import serverJson from "../data/components/server.json";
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

/**
 * A sourced default that the player may set anywhere in a range: `value` is
 * the default, `min` and `max` the range the source supports.
 */
export interface SourcedRange extends Sourced<number> {
  readonly min: number;
  readonly max: number;
}

/** Defaults for the simulation engine itself (not for any component). */
export interface SimDefaults {
  /** Fixed simulation steps per simulated second. */
  readonly ticksPerSecond: Sourced<number>;
  /** Hours in a billing month, to turn hourly costs into monthly ones. */
  readonly hoursPerMonth: Sourced<number>;
}

export const simDefaults: SimDefaults = simJson;

/**
 * Default numbers for one kind of component. The sim turns this into a
 * ComponentSpec by taking each value; the sources stay here for the player
 * (and reviewers) to check.
 */
export interface ComponentDefaults {
  readonly id: string;
  readonly name: string;
  /** S: mean time one server (thread) takes per request, in ms. */
  readonly serviceTimeMs: Sourced<number>;
  /**
   * Requests one instance works on in parallel (threads). Throughput is not
   * stored: the sim derives it as concurrency × 1000 / S.
   */
  readonly concurrencyPerInstance: Sourced<number>;
  /**
   * S for reads and for writes, ms, in place of serviceTimeMs (a database
   * answers a read faster than it commits a write). Absent: serviceTimeMs.
   */
  readonly readServiceTimeMs?: Sourced<number>;
  readonly writeServiceTimeMs?: Sourced<number>;
  /** Cost of running one instance for an hour, in US dollars. */
  readonly costPerInstanceHour: Sourced<number>;
  /** Requests that can wait in the queue before new ones are dropped. */
  readonly queueCapacity: Sourced<number>;
  /** How long a request may wait before it fails as a timeout, in ms. */
  readonly timeoutMs: Sourced<number>;
  /**
   * Whether the component health-checks its downstream targets and routes
   * only to healthy ones (a load balancer). Absent means false.
   */
  readonly healthChecks?: Sourced<boolean>;
  /**
   * Share of the reads a node of this kind answers itself (a cache's hit
   * rate), 0–1, with the range the source supports. Absent means 0.
   */
  readonly hitRate?: SourcedRange;
  /**
   * Whether callers bypass the component when it is down (a cache-aside
   * client falls back to the database). Absent means false.
   */
  readonly failOpen?: Sourced<boolean>;
  /**
   * Cache-aside: the caller makes the calls behind the component (on a miss,
   * a write), so they hold none of its slots. Absent means false.
   */
  readonly aside?: Sourced<boolean>;
  /**
   * What the component offers as a data store, for requirement checks: all
   * three or none. Absent means it stores no data (a server, a balancer).
   * consistency is "strong" (a read sees every write committed before it)
   * or "eventual".
   */
  readonly supportsTransactions?: Sourced<boolean>;
  readonly supportsJoins?: Sourced<boolean>;
  readonly consistency?: Sourced<string>;
}

/** Defaults for every component kind, keyed by component id. */
export const componentDefaults: {
  readonly server: ComponentDefaults;
  readonly "load-balancer": ComponentDefaults;
  readonly cache: ComponentDefaults;
  readonly database: ComponentDefaults;
} = {
  server: serverJson,
  "load-balancer": loadBalancerJson,
  cache: cacheJson,
  database: databaseJson,
};
