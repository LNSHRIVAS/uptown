// Plain-data types for the simulation. No behavior lives here.
//
// Units: rates are requests per second (req/s), times are milliseconds,
// costs are currency units per hour.

import type { RngState } from "./rng";

/** The kinds of request the town sends. */
export type RequestType = "read" | "write" | "static";

export const REQUEST_TYPES: readonly RequestType[] = Object.freeze([
  "read",
  "write",
  "static",
]);

/** Which requests an edge carries: one request type, or all of them. */
export type EdgeFilter = RequestType | "all";

/**
 * How a caller waits for an edge's downstream. "sync" (the default) holds the
 * caller's thread until the downstream answers, so the downstream's response
 * time adds to the caller's effective service time and its failures fail the
 * caller's request. "async" is fire and forget: the caller does not wait.
 */
export type EdgeMode = "sync" | "async";

export const EDGE_MODES: readonly EdgeMode[] = Object.freeze(["sync", "async"]);

/** A rate for each request type, in req/s. */
export type TrafficMix = Readonly<Record<RequestType, number>>;

/**
 * What a kind of component can do. The numbers come from @uptown/content,
 * where each one cites a source; the engine only sees the values.
 */
export interface ComponentSpec {
  readonly id: string;
  readonly name: string;
  /**
   * Requests one instance works on in parallel (e.g. Puma threads). Each is
   * one M/M/c server, so a node has c = instances × concurrencyPerInstance.
   */
  readonly concurrencyPerInstance: number;
  /**
   * S: mean time one server takes per request, in ms. Throughput is derived
   * from it, μ = concurrencyPerInstance × 1000 / S, so the two never disagree.
   * The time for every request type without queries of its own (see
   * `queries`), and an idle node's response time before the first tick.
   */
  readonly serviceTimeMs: number;
  /**
   * What one request of each type costs, as the queries it runs (a data
   * store): S_type = Σ count × the profile's service time. A node's S is
   * then the mean over the request mix at it (see mixServiceTimeMs). A
   * type without an entry takes serviceTimeMs. A node may replace a type's
   * entry (NodeInstance.queries).
   */
  readonly queries?: QueryMix;
  /**
   * Admission limit per instance (a database's connection pool): at most
   * this many requests are inside one instance at once. The servers are
   * min(concurrencyPerInstance, poolSize) per instance, so a pool smaller
   * than the parallelism leaves servers idle and a bigger one adds none.
   * Absent: no limit beyond concurrencyPerInstance.
   */
  readonly poolSize?: number;
  /**
   * What the component offers as a data store, for requirement checks
   * (checkRequirements). Absent: it stores no data (a server, a balancer).
   */
  readonly capabilities?: Capabilities;
  /** Cost of running one instance for an hour. */
  readonly costPerInstanceHour: number;
  /**
   * Requests that can wait in the node's queue (shared by all instances).
   * Arrivals that do not fit are dropped as errors. A whole number ≥ 1.
   */
  readonly queueCapacity: number;
  /** A request that would wait longer than this fails as a timeout, in ms. */
  readonly timeoutMs: number;
  /**
   * Drop requests that waited past timeoutMs before working on them
   * (rack-timeout's wait_timeout). Without it (the default) the node works
   * on every request it takes in, even one its client already gave up on,
   * and that request's calls go on downstream as abandoned load.
   */
  readonly dropStaleRequests?: boolean;
  /**
   * Whether the node health-checks its downstreams (a load balancer does):
   * it routes only to targets that are up, re-splitting by weight over
   * them, and fails the requests of a type whose targets are all down.
   * Without it (the default) a node sends to its targets whatever their
   * health, and requests sent to a down target fail there.
   */
  readonly healthChecks?: boolean;
  /**
   * Default hit rate h for nodes of this kind, 0–1: the share of the reads
   * a node serves that it answers itself (cache hits), so they complete
   * there; the misses (1 − h) and every other type go on downstream. A node
   * may set its own (NodeInstance.hitRate). Absent means 0: nothing is
   * answered early, the node forwards everything it can.
   */
  readonly hitRate?: number;
  /**
   * Whether the node's callers bypass it when it is down (a cache: a
   * cache-aside client treats a cache that does not answer as a miss). A
   * down fail-open node does no work and fails nothing: everything that
   * reaches it goes straight on along its edges, and its callers wait on
   * those calls instead. Without it (the default) a down node fails what
   * reaches it.
   */
  readonly failOpen?: boolean;
  /**
   * Cache-aside: the caller, not this node, makes the calls behind it. The
   * node's own work ends with its lookup, so what it forwards (misses,
   * writes) holds none of its slots and is not subject to its timeout. The
   * wait on those forwards goes into the response time its callers see
   * (R), so their threads are held and their timeouts apply. The topology
   * stays caller → cache → database, so the town can draw it. Without it
   * (the default) the node is a sync caller itself (read-through).
   */
  readonly aside?: boolean;
  /**
   * The request types the node's hit rate applies to (default: reads, as
   * for a cache). A CDN answers static requests at the edge instead.
   */
  readonly cachedTypes?: readonly RequestType[];
  /**
   * S for a request type, ms, in place of serviceTimeMs for each type it
   * names (an app server ships a static file much faster than it renders a
   * page). Queries, where a type has them, take precedence.
   */
  readonly serviceTimeByType?: Partial<Record<RequestType, number>>;
  /**
   * Usage cost per million requests the node receives, on top of its
   * instance hours (a CDN's request fee, a queue's API calls). Absent: 0.
   */
  readonly costPerMillionRequests?: number;
  /**
   * A message broker (a queue): it accepts what reaches it at once, holds it
   * as a backlog and lets its consumers (the nodes behind it) pull work at
   * their own pace, so a slow consumer grows the backlog instead of slowing
   * or failing the producers. What reaches it ends there as a request (the
   * enqueue is the answer) and goes on as a job. See CLAUDE.md, "Message
   * queue". timeoutMs is the message retention period: a message older than
   * that is deleted unprocessed, as a job error.
   */
  readonly broker?: boolean;
  /**
   * For a broker: the most messages a consumer holds per server (thread) at
   * once, received but not finished (SQS receives up to 10 per call). The
   * pull keeps each consumer's occupancy at servers × deliveryBatch.
   */
  readonly deliveryBatch?: number;
}

/**
 * One kind of database query (from @uptown/content): the time one query
 * holds one of the node's parallel servers (a vCPU), ms.
 */
export interface QueryProfile {
  readonly id: string;
  readonly name: string;
  readonly serviceTimeMs: number;
  /**
   * The profile this query becomes on a node whose tables have the index
   * (NodeInstance.indexed): an unindexed scan becomes an indexed range.
   * Absent: an index changes nothing.
   */
  readonly indexed?: QueryProfile;
}

/** How many queries of a profile one request runs, on average (may be a fraction: 0.2 = one request in five). */
export interface QueryCount {
  readonly profile: QueryProfile;
  readonly count: number;
}

/** The queries one request of each type runs. A type without an entry has none of its own. */
export type QueryMix = Partial<Record<RequestType, readonly QueryCount[]>>;

/** How up to date a store's reads are with its writes. */
export type Consistency = "strong" | "eventual";

export const CONSISTENCIES: readonly Consistency[] = Object.freeze([
  "strong",
  "eventual",
]);

/** What a data store can do, for requirement checks. From @uptown/content. */
export interface Capabilities {
  /** All-or-nothing groups of writes (BEGIN … COMMIT, with rollback). */
  readonly supportsTransactions: boolean;
  /** Queries across several tables at once. */
  readonly supportsJoins: boolean;
  /** "strong": a read sees every write committed before it. "eventual": it may not yet. */
  readonly consistency: Consistency;
}

/** A placed component in the data center: a spec and how many instances run it. */
export interface NodeInstance {
  readonly id: string;
  readonly spec: ComponentSpec;
  /** c: number of identical instances. A whole number; 0 means the node is down. */
  readonly instances: number;
  /**
   * Marks the node unhealthy (crashed, failing its health checks). A down
   * node serves nothing: requests that reach it fail at once, and the ones
   * it held when it went down are lost as errors. Its instances still run,
   * so they still cost. A node with 0 instances is down too.
   */
  readonly down?: boolean;
  /**
   * This node's hit rate, 0–1, in place of its component's default
   * (ComponentSpec.hitRate): the share of served reads it answers itself.
   * A plain input for now; later it will follow from working set and TTL.
   */
  readonly hitRate?: number;
  /**
   * The queries this node's requests run, per type, in place of its
   * component's (ComponentSpec.queries) for each type it names: what the
   * service using a database asks of it.
   */
  readonly queries?: QueryMix;
  /**
   * Whether the node's tables have the indexes its queries need: every
   * query profile with an indexed version (QueryProfile.indexed) runs as
   * that one. The player's "add an index". Absent means false.
   */
  readonly indexed?: boolean;
}

/**
 * A directed connection that forwards served traffic from one node to another.
 * Without a filter (or with "all") it carries every request type.
 */
export interface Edge {
  readonly from: string;
  readonly to: string;
  readonly filter?: EdgeFilter;
  /** Whether the caller waits for this call. Defaults to "sync". */
  readonly mode?: EdgeMode;
  /**
   * Routing weight, a positive number (default 1). Each request type is
   * split across the edges that accept it in proportion to their weights:
   * weighted round robin, as a rate split.
   */
  readonly weight?: number;
}

/** Traffic arriving from outside the data center (the town) at a node. */
export interface Ingress {
  readonly to: string;
  /** Offered load per request type, in req/s. Missing types are 0. */
  readonly rates: Partial<TrafficMix>;
}

/**
 * The load offered to the data center during one tick. It is an input to
 * step(), not part of the topology: the scenario runner (and later the town)
 * provides it every tick, so load can change while the wiring stays put.
 */
export type Traffic = readonly Ingress[];

/** The data center's wiring. */
export interface Topology {
  readonly nodes: readonly NodeInstance[];
  readonly edges: readonly Edge[];
}

/** How the simulation runs. */
export interface SimConfig {
  /** Fixed steps per simulated second. Independent of frame rate. */
  readonly ticksPerSecond: number;
  /** Seed for the RNG. Same topology, config and seed give identical output. */
  readonly seed: number;
}

/** What a caller passes to createSim: the seed is required, the rest has defaults. */
export type SimConfigInput = Pick<SimConfig, "seed"> & Partial<SimConfig>;

/** A running simulation. Plain, immutable data: step() returns a new one. */
export interface Sim {
  readonly topology: Topology;
  readonly config: SimConfig;
  /** Node ids in topological order: every node comes after all its upstreams. */
  readonly order: readonly string[];
  /** Ticks completed so far. */
  readonly tick: number;
  readonly rng: RngState;
  /**
   * Requests at each node (waiting, or in the node's own work) at the end
   * of the last tick, by request type, keyed by node id. This is the queue
   * state that makes load build up and drain over time instead of jumping.
   * A request in a sync call is counted at the downstream it called, once.
   */
  readonly queues: Readonly<Record<string, TrafficMix>>;
  /**
   * Abandoned requests at each node (waiting or in service), by request
   * type, keyed by node id: their caller already gave up mid-call and
   * counted them as errors, but this node still works on them. Kept apart
   * from `queues`, which holds the live requests, so the books balance:
   * offered = throughput + errors + change in the live requests in queues.
   */
  readonly abandoned: Readonly<Record<string, TrafficMix>>;
  /**
   * Jobs at each node (waiting or in its own work), by request type, keyed
   * by node id: work that no user is waiting on any more, because the
   * request that caused it was answered when it was handed along an async
   * edge or accepted by a broker. A broker's backlog is its jobs. Kept apart
   * from `queues`, so the books balance for each: jobs enqueued = jobs
   * completed + job errors + change in the jobs here.
   */
  readonly jobs: Readonly<Record<string, TrafficMix>>;
  /**
   * When the messages in each broker's backlog arrived, oldest first, keyed
   * by node id (empty for other nodes): the age of the oldest message comes
   * from it, and messages past the retention period expire from its head.
   */
  readonly messageArrivals: Readonly<Record<string, readonly ArrivalBucket[]>>;
  /**
   * R: the mean time a sync call to each node held its caller during the
   * last tick, ms, keyed by node id. Callers read it on the next tick (the
   * one-tick lag, see CLAUDE.md), because topological order serves them
   * before their downstreams. Starts at each node's own service time.
   */
  readonly responseMs: Readonly<Record<string, number>>;
  /**
   * The paths behind responseMs, keyed by node id, then request type: the
   * shares of last tick's sync calls of that type to the node that took
   * each path at and below it, and how long each held its caller, ms (a
   * cache's read hits and misses, a dropped call at 0 ms). Each type's
   * shares sum to 1; weighted by the node's request mix, their mean is
   * responseMs. Callers hold each path against their own timeout (per-path
   * timeouts, CLAUDE.md). Starts at one answered path of the node's own
   * service time.
   */
  readonly responsePaths: Readonly<
    Record<string, Readonly<Record<RequestType, readonly ResponsePath[]>>>
  >;
}

/** A share of a node's requests and how long their downstream calls take, ms. */
export interface DownstreamPath {
  readonly share: number;
  readonly ms: number;
}

/**
 * One way a sync call can go at and below a node: the share of calls
 * taking it, how long it holds the caller, ms, and what the node did with
 * it: answered it itself (a cache hit, a type no edge takes, a request it
 * handed on along an async edge), forwarded it along a sync edge, or
 * refused it (dropped, or down: the call fails at once).
 */
export interface ResponsePath extends DownstreamPath {
  readonly outcome: "answered" | "forwarded" | "refused";
}

/**
 * Messages that reached a broker over one stretch of time, spread evenly
 * over it: `count` of them arrived between fromSeconds and toSeconds.
 */
export interface ArrivalBucket {
  readonly fromSeconds: number;
  readonly toSeconds: number;
  readonly count: number;
}

/** One node's metrics for one tick. */
export interface NodeMetrics {
  readonly nodeId: string;
  /** Whether the node was down this tick (see NodeInstance.down). */
  readonly down: boolean;
  /** λ: total inbound rate, req/s, abandoned load included. */
  readonly arrivalRate: number;
  /**
   * Rate of live requests and jobs that finished this node's own work in
   * time and were handed downstream (or completed here), req/s.
   */
  readonly servedRate: number;
  /**
   * Rate of live requests and jobs whose path ended at this node, req/s:
   * those it answered itself (cache hits), those of types no edge accepts,
   * and requests answered because their work went on as a job (handed
   * along an async edge, or accepted by a broker). The rest of servedRate
   * went on downstream.
   */
  readonly completedRate: number;
  /**
   * Rate of live requests and jobs that failed at this node, req/s:
   * dropped, timed out in the queue, timed out mid-call (the node gave up
   * while its sync calls were still running; those calls go on as
   * abandoned load), or, at a broker, expired past the retention period.
   */
  readonly errorRate: number;
  /** The part of errorRate that were jobs, req/s. */
  readonly jobErrorRate: number;
  /** The part of completedRate that were jobs finishing their work, req/s. */
  readonly jobCompletedRate: number;
  /**
   * Rate of live requests this node turned into jobs, req/s: answered here
   * and handed on along its async edges, or, at a broker, accepted.
   */
  readonly enqueuedRate: number;
  /**
   * The age of the oldest message in a broker's backlog, ms (0 when it is
   * empty, and for every other node): how far behind its consumers are.
   */
  readonly oldestMessageAgeMs: number;
  /**
   * Rate of abandoned requests this node's servers worked on (served or
   * timed out), req/s: work for requests whose caller already gave up.
   * It uses capacity like any other request but is never throughput.
   */
  readonly wastedRate: number;
  /**
   * Rate of this node's sync calls that failed further downstream, req/s.
   * Those requests fail for this node's callers too, but the system totals
   * count each failure once, at the node where it happened.
   */
  readonly downstreamErrorRate: number;
  /** ρ = λ / capacity, with capacity = c × 1000 / S_eff. Can exceed 1 when overloaded. */
  readonly utilization: number;
  /**
   * Requests waiting (not in service) in this node's queue. Never above
   * queueCapacity. For a broker, its backlog: messages not yet delivered.
   */
  readonly queueDepth: number;
  /**
   * Median response time of the requests this node served in time, ms,
   * including the time spent in sync calls (S_eff). null (no data) when it
   * served next to none this tick (below minMeasuredRate, @uptown/content):
   * down, idle, or every request timing out.
   */
  readonly p50Ms: number | null;
  /** 99th percentile response time, ms, as p50Ms; null when there is no data. */
  readonly p99Ms: number | null;
  /** Running cost of this node, per hour: its instances, plus its requests at costPerMillionRequests. */
  readonly costPerHour: number;
  /**
   * D: mean time a request here spends waiting on sync calls, ms. Weighted
   * by the share of requests calling each edge, from the downstreams'
   * response times on the previous tick, capped at this node's timeout.
   */
  readonly downstreamMs: number;
  /** S_eff = S + D: how long a request holds one of this node's threads, ms. */
  readonly effectiveServiceMs: number;
  /**
   * R: mean time a sync call to this node holds its caller, ms: the share of
   * calls not dropped (drops fail fast) × (S_eff + mean wait, capped at the
   * timeout). For a cache-aside node it adds the wait on what it forwards,
   * which the caller spends (ComponentSpec.aside).
   */
  readonly responseMs: number;
  /**
   * Threads (a balancer's connections) held waiting on sync calls, at the
   * end of the tick: requests handed on per second × D, by Little's law.
   * The requests themselves wait at the downstreams, which count them; a
   * caller hands a request on as soon as its own work is done. Together
   * with the threads doing own work these make up utilization.
   */
  readonly inCall: number;
}

/**
 * System-wide totals for one tick.
 *
 * End-to-end latency is a simplification: a path's p50 (p99) is the sum of
 * the p50s (p99s) of the nodes along it, each node's own part (its p50 or
 * p99 minus the downstreamMs it spends in sync calls, which the downstream
 * nodes on the path add themselves). Real tails rarely line up on every
 * hop, so summing percentiles overstates the true end-to-end percentile (it
 * is conservative). Where traffic takes several paths, p50 is the
 * traffic-weighted mean over the paths that complete requests and p99 is the
 * worst such path's, so a slow minority path still shows in the tail.
 */
export interface SystemTotals {
  /**
   * Load arriving from outside (clients, the town), req/s. A request is
   * answered (throughput) when its path ends, or when its work goes on as
   * a job (an async edge, a broker): the jobs are counted under `jobs`.
   */
  readonly offeredRate: number;
  /** Requests that finished their whole path successfully, req/s. */
  readonly throughput: number;
  /** Requests that failed anywhere (dropped or timed out), req/s. */
  readonly errorRate: number;
  /** errorRate / (throughput + errorRate): the share of finished requests that failed, 0–1. 0 when nothing finished. */
  readonly errorFraction: number;
  /**
   * End-to-end median response time of successful requests, ms (see
   * above). null (no data) when next to nothing succeeded this tick
   * (throughput below minMeasuredRate, @uptown/content).
   */
  readonly p50Ms: number | null;
  /**
   * End-to-end 99th percentile response time of successful requests, ms
   * (see above): the worst path that completes at least minMeasuredRate.
   * null when there is no data.
   */
  readonly p99Ms: number | null;
  /** Total running cost, per hour. */
  readonly costPerHour: number;
  /** Total running cost, per month (costPerHour × hours per month from @uptown/content). */
  readonly costPerMonth: number;
  /** Background work: jobs, which no user waits on (see Sim.jobs). */
  readonly jobs: JobTotals;
}

/**
 * What one edge carried this tick, req/s, by class: the rates its caller
 * handed along it, the same rates that arrive at its target. A health
 * checking caller sends nothing along an edge to a down target.
 */
export interface EdgeMetrics {
  readonly from: string;
  readonly to: string;
  /** Live requests (a sync edge) sent along it. */
  readonly liveRate: number;
  /** Jobs: live requests turned into jobs (an async edge), jobs going on, or a broker's deliveries. */
  readonly jobRate: number;
  /** Abandoned load: calls whose caller already gave up (see NodeMetrics.wastedRate). */
  readonly abandonedRate: number;
}

/** System-wide totals for jobs over one tick. Conserved: enqueued = completed + errors + change in jobs held. */
export interface JobTotals {
  /** Requests turned into jobs, req/s. */
  readonly enqueuedRate: number;
  /** Jobs that finished their whole path, req/s. */
  readonly completedRate: number;
  /** Jobs that failed anywhere (dropped, timed out, expired), req/s. */
  readonly errorRate: number;
  /** Jobs held anywhere at the end of the tick (broker backlogs and consumers' work in progress). */
  readonly inSystem: number;
  /** The oldest message's age over all brokers, ms. */
  readonly oldestMessageAgeMs: number;
}

/** The immutable result of one tick. Everything the player sees derives from these. */
export interface Snapshot {
  /** The tick this snapshot describes, counting from 1. */
  readonly tick: number;
  /** Simulated seconds elapsed at the end of this tick. */
  readonly timeSeconds: number;
  /** Per-node metrics, in topological order. */
  readonly nodes: readonly NodeMetrics[];
  /** What each edge carried this tick, in the topology's edge order. */
  readonly edges: readonly EdgeMetrics[];
  readonly totals: SystemTotals;
}

/** What step() returns: the advanced sim and the snapshot of the tick it ran. */
export interface StepResult {
  readonly sim: Sim;
  readonly snapshot: Snapshot;
}
