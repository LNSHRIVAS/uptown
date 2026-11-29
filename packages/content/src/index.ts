import cacheJson from "../data/components/cache.json";
import cdnJson from "../data/components/cdn.json";
import databaseJson from "../data/components/database.json";
import loadBalancerJson from "../data/components/load-balancer.json";
import queryProfilesJson from "../data/query-profiles.json";
import queueJson from "../data/components/queue.json";
import serverJson from "../data/components/server.json";
import cardsJson from "../data/cards.json";
import servicesJson from "../data/services.json";
import simJson from "../data/sim.json";
import unlocksJson from "../data/unlocks.json";
import townJson from "../data/town.json";
import levelsJson from "../data/levels.json";
import lessonsJson from "../data/lessons.json";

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
  /** Most downstream paths a node publishes to its callers (per-path timeouts). */
  readonly maxResponsePaths: Sourced<number>;
  /** Successful req/s below which a latency is reported as no data (null). */
  readonly minMeasuredRate: Sourced<number>;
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
   * What one request of each type costs a data store, as queries per
   * request by query profile id (query-profiles.json), e.g.
   * { "read": { "pk-lookup": 1 } }. A type without an entry takes
   * serviceTimeMs. Absent: every type takes serviceTimeMs.
   */
  readonly queries?: Sourced<QueryCounts>;
  /**
   * Admission limit: the most requests inside the component at once (a
   * database's connection pool). The servers are then min(concurrency,
   * poolSize) per instance. Absent: no limit beyond concurrency.
   */
  readonly poolSize?: Sourced<number>;
  /** Cost of running one instance for an hour, in US dollars. */
  readonly costPerInstanceHour: Sourced<number>;
  /** Requests that can wait in the queue before new ones are dropped. */
  readonly queueCapacity: Sourced<number>;
  /** How long a request may wait before it fails as a timeout, in ms. */
  readonly timeoutMs: Sourced<number>;
  /**
   * Whether requests that waited past timeoutMs are dropped before the
   * component works on them (rack-timeout's wait_timeout). Absent means
   * false: it works on every request it takes in, stale or not.
   */
  readonly dropStaleRequests?: Sourced<boolean>;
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
   * The request types hitRate applies to ("read", "write", "static").
   * Absent: reads, as for a cache. A CDN caches static requests.
   */
  readonly cachedTypes?: Sourced<readonly string[]>;
  /**
   * S for some request types, ms, in place of serviceTimeMs, e.g.
   * { "static": 6.3 } for an app server shipping a file. Absent: every
   * type without queries takes serviceTimeMs.
   */
  readonly serviceTimeByType?: Sourced<
    Partial<Record<"read" | "write" | "static", number>>
  >;
  /**
   * Usage cost per million requests the component receives, in US dollars,
   * on top of its instance hours (a CDN's request fee, a queue's API
   * calls). Absent means 0.
   */
  readonly costPerMillionRequests?: Sourced<number>;
  /**
   * A message broker (a queue): accepts at once, holds a backlog and lets
   * its consumers pull at their own pace. timeoutMs is then the message
   * retention period. Absent means false.
   */
  readonly broker?: Sourced<boolean>;
  /**
   * For a broker: the most messages a consumer holds per thread at once
   * (received, not yet finished).
   */
  readonly deliveryBatch?: Sourced<number>;
  /**
   * What the component offers as a data store, for requirement checks: all
   * three or none. Absent means it stores no data (a server, a balancer).
   * consistency is "strong" (a read sees every write committed before it)
   * or "eventual".
   */
  readonly supportsTransactions?: Sourced<boolean>;
  readonly supportsJoins?: Sourced<boolean>;
  readonly consistency?: Sourced<string>;
  /**
   * The sizes the player can pick for one instance (a bigger dyno, a bigger
   * database instance), each with its own servers and price and a source.
   * "small" is the component's defaults. Absent: one size (a managed
   * service that scales itself).
   */
  readonly sizes?: Readonly<Record<SizeId, ComponentSize>>;
}

/** The sizes a component can come in. */
export type SizeId = "small" | "medium" | "large";
export const SIZE_IDS: readonly SizeId[] = ["small", "medium", "large"];

/** One size of a component: what changes with it, with its source. */
export interface ComponentSize {
  /** The product's name for it, e.g. "Standard-2X" or "db.m5.xlarge". */
  readonly name: string;
  readonly concurrencyPerInstance: number;
  readonly costPerInstanceHour: number;
  /** Absent: the component's queueCapacity. */
  readonly queueCapacity?: number;
  readonly source: Source;
}

/** Queries per request by query profile id, for each request type that has them. */
export type QueryCounts = Partial<
  Record<"read" | "write" | "static", Readonly<Record<string, number>>>
>;

/**
 * One kind of database query and what it costs (query-profiles.json): the
 * time one query holds one of the database's parallel servers (a vCPU).
 */
export interface QueryProfileDefaults {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly serviceTimeMs: Sourced<number>;
  /**
   * The profile this query becomes once its table has the right index (an
   * unindexed scan becomes an indexed range scan). Absent: an index changes
   * nothing.
   */
  readonly indexedAs?: Sourced<string>;
}

/** Every query profile, keyed by id. */
export const queryProfileDefaults: Readonly<
  Record<string, QueryProfileDefaults>
> = queryProfilesJson;

/** Defaults for every component kind, keyed by component id. */
export const componentDefaults: {
  readonly server: ComponentDefaults;
  readonly "load-balancer": ComponentDefaults;
  readonly cache: ComponentDefaults;
  readonly database: ComponentDefaults;
  readonly cdn: ComponentDefaults;
  readonly queue: ComponentDefaults;
} = {
  server: serverJson,
  "load-balancer": loadBalancerJson,
  cache: cacheJson,
  database: databaseJson,
  cdn: cdnJson,
  queue: queueJson,
};

/** A number or flag a content file sets for its own reasons, with why. */
export interface Explained<T> {
  readonly value: T;
  readonly reason: string;
}

/**
 * A town service the player builds for: where its traffic comes in (its
 * door), what its data needs (the requirement checks) and the traffic its
 * townsfolk send, as scenario clients without a target (the player's
 * design connects the door to its first piece).
 */
export interface ServiceDefaults {
  readonly id: string;
  readonly name: string;
  /** What the door on the data center floor is called. */
  readonly door: string;
  readonly description: string;
  /** What its writes keep, in plain words ("the orders"). */
  readonly records?: string;
  /** How the town's day drives its traffic (levels), see ServiceDay. */
  readonly day?: ServiceDay;
  readonly requirements: Partial<
    Record<
      "needsTransactions" | "needsJoins" | "needsStrongConsistency",
      Explained<boolean>
    >
  >;
  readonly clients: readonly {
    readonly id: string;
    readonly rate:
      | { readonly kind: "constant"; readonly rps: number }
      | {
          readonly kind: "piecewise";
          readonly points: readonly {
            readonly atSeconds: number;
            readonly rps: number;
          }[];
        };
    readonly mix: Partial<Record<"read" | "write" | "static", number>>;
    readonly source: Source;
  }[];
}

/** Every service, keyed by id. */
export const serviceDefaults: Readonly<Record<string, ServiceDefaults>> =
  servicesJson as Readonly<Record<string, ServiceDefaults>>;

/** A tab of the build drawer: a job, not a product. */
export interface CardTab {
  readonly id: string;
  readonly name: string;
}

/**
 * A component as the build drawer offers it, in plain words: what it is,
 * the real product, one strength, one weakness and what it is best for.
 * Its numbers (price, sizes) come from the component's own content.
 */
export interface CardDefaults {
  readonly component: string;
  /** The tabs it shows under (a cache makes things faster and stores data). */
  readonly tabs: readonly string[];
  readonly name: string;
  readonly product: string;
  readonly strength: string;
  readonly weakness: string;
  readonly bestFor: string;
  /**
   * For a component that passes writes on (a cache-aside cache), what the
   * card says instead of a ✗ per requirement: "Can't store {records} on
   * its own", with {records} the service's records ("the orders").
   */
  readonly aloneHint?: string;
}

export const cardDefaults: {
  readonly tabs: readonly CardTab[];
  readonly cards: readonly CardDefaults[];
} = cardsJson;

/** Which cards a level offers, by component id. */
export interface Unlocks {
  /** The level the build drawer uses when none is named. */
  readonly default: string;
  readonly levels: Readonly<
    Record<string, { readonly name: string; readonly cards: readonly string[] }>
  >;
}

export const unlocks: Unlocks = unlocksJson;

/** A value with the reason it was chosen (level design, not a measured number). */
export interface Reasoned<T> {
  readonly value: T;
  readonly reason: string;
}

/**
 * How the town's day drives a service's traffic: the share of residents
 * who visit it during each of the town's routines, and what a visit sends.
 */
export interface ServiceDay {
  readonly requestsPerVisit: Sourced<number>;
  readonly mix: Sourced<Partial<Record<"read" | "write" | "static", number>>>;
  /** Share of residents visiting during each routine, by routine id. */
  readonly visits: Readonly<Record<string, Explained<number>>>;
}

/**
 * A routine of the town's day: residents' visits spread over [from, to],
 * rising to a peak and falling again. Times are "HH:MM" on the town clock.
 */
export interface TownRoutine {
  readonly id: string;
  readonly name: string;
  readonly from: string;
  readonly peak: string;
  readonly to: string;
  readonly reason: string;
}

/** The town: its clock, residents and the routines of its day. */
export interface TownDefaults {
  readonly clock: {
    readonly dayStarts: Explained<string>;
    readonly dayEnds: Explained<string>;
    readonly townMinutesPerSecond: Explained<number>;
  };
  readonly residents: Sourced<number>;
  readonly routines: readonly TownRoutine[];
}

export const townDefaults: TownDefaults = townJson;

/** A need of the level's citizen, in plain words. */
export interface LevelNeed {
  readonly id: string;
  readonly text: string;
  readonly detail: string;
  /** The service requirement it stands for, if any. */
  readonly requirement?:
    "needsTransactions" | "needsJoins" | "needsStrongConsistency";
  /** The p99 goal it stands for, if any, ms. */
  readonly p99GoalMs?: Explained<number>;
}

/** Thresholds of one kind of message (all in simulated seconds or shares). */
export type MessageRule = Readonly<Record<string, Explained<number>>>;

/** A level: a citizen's request, what winning takes, and its messages. */
export interface LevelDefaults {
  readonly id: string;
  readonly number: number;
  readonly title: string;
  /** The service it builds (services.json). */
  readonly service: string;
  /** The unlocks.json level whose cards it offers. */
  readonly cards: string;
  readonly citizen: {
    readonly name: string;
    readonly role: string;
    readonly portrait: string;
  };
  readonly request: {
    readonly greeting: string;
    readonly body: readonly string[];
    readonly signoff: string;
  };
  readonly needs: readonly LevelNeed[];
  readonly budgetPerMonth: Explained<number>;
  readonly win: {
    readonly rushFrom: string;
    readonly until: string;
    readonly p99WithinShare: Explained<number>;
    readonly maxErrorShare: Explained<number>;
  };
  readonly messages: {
    readonly grumble: MessageRule;
    readonly chat: MessageRule;
    readonly phone: MessageRule;
    readonly lines: Readonly<Record<string, readonly string[]>>;
  };
  /** The lesson for each kind of ending, by lesson id (lessons.json). */
  readonly lessons: Readonly<Record<string, string>>;
}

export const levelDefaults: Readonly<Record<string, LevelDefaults>> =
  levelsJson as Readonly<Record<string, LevelDefaults>>;

/** A lesson card: a real concept, explained in plain words, with a source. */
export interface LessonDefaults {
  readonly id: string;
  /** The real name of the concept. */
  readonly concept: string;
  readonly title: string;
  readonly body: readonly string[];
  readonly source: Source;
}

export const lessonDefaults: Readonly<Record<string, LessonDefaults>> =
  lessonsJson;
