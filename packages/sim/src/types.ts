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

/** A rate for each request type, in req/s. */
export type TrafficMix = Readonly<Record<RequestType, number>>;

/**
 * What a kind of component can do. The numbers come from @uptown/content,
 * where each one cites a source; the engine only sees the values.
 */
export interface ComponentSpec {
  readonly id: string;
  readonly name: string;
  /** μ: requests one instance completes per second at full utilization. */
  readonly throughputPerInstance: number;
  /** S: mean time to serve one request with no queueing, in ms. */
  readonly serviceTimeMs: number;
  /** Cost of running one instance for an hour. */
  readonly costPerInstanceHour: number;
  /**
   * Requests that can wait in the node's queue (shared by all instances).
   * Arrivals that do not fit are dropped as errors. A whole number ≥ 0.
   */
  readonly queueCapacity: number;
  /** A request that would wait longer than this fails as a timeout, in ms. */
  readonly timeoutMs: number;
}

/** A placed component in the data center: a spec and how many instances run it. */
export interface NodeInstance {
  readonly id: string;
  readonly spec: ComponentSpec;
  /** c: number of identical instances. A positive integer. */
  readonly instances: number;
}

/**
 * A directed connection that forwards served traffic from one node to another.
 * Without a filter (or with "all") it carries every request type.
 */
export interface Edge {
  readonly from: string;
  readonly to: string;
  readonly filter?: EdgeFilter;
}

/** Traffic arriving from outside the data center (the town) at a node. */
export interface Ingress {
  readonly to: string;
  /** Offered load per request type, in req/s. Missing types are 0. */
  readonly rates: Partial<TrafficMix>;
}

/** The data center's wiring and the load offered to it. */
export interface Topology {
  readonly nodes: readonly NodeInstance[];
  readonly edges: readonly Edge[];
  readonly ingress: readonly Ingress[];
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
   * Requests waiting in each node's queue at the end of the last tick, by
   * request type, keyed by node id. Only overload (or draining after it)
   * leaves a backlog; below saturation queueing is steady-state and empty here.
   */
  readonly queues: Readonly<Record<string, TrafficMix>>;
}

/** One node's metrics for one tick. */
export interface NodeMetrics {
  readonly nodeId: string;
  /** λ: total inbound rate, req/s. */
  readonly arrivalRate: number;
  /** Rate completed and forwarded downstream, req/s. */
  readonly servedRate: number;
  /** Rate that failed at this node (dropped or timed out), req/s. */
  readonly errorRate: number;
  /** ρ = λ / (c × μ). Can exceed 1 when overloaded. */
  readonly utilization: number;
  /**
   * Requests waiting in this node's queue: the backlog when overloaded,
   * otherwise the steady-state mean λ × Wq (Little's law).
   */
  readonly queueDepth: number;
  /** Median response time, ms. */
  readonly p50Ms: number;
  /** 99th percentile response time, ms. */
  readonly p99Ms: number;
  /** Running cost of this node's instances, per hour. */
  readonly costPerHour: number;
}

/** System-wide totals for one tick. */
export interface SystemTotals {
  /** Load arriving from the town, req/s. */
  readonly offeredRate: number;
  /** Requests that finished their whole path successfully, req/s. */
  readonly completedRate: number;
  /** Sum of every node's error rate, req/s. */
  readonly errorRate: number;
  /** Total running cost, per hour. */
  readonly costPerHour: number;
}

/** The immutable result of one tick. Everything the player sees derives from these. */
export interface Snapshot {
  /** The tick this snapshot describes, counting from 1. */
  readonly tick: number;
  /** Simulated seconds elapsed at the end of this tick. */
  readonly timeSeconds: number;
  /** Per-node metrics, in topological order. */
  readonly nodes: readonly NodeMetrics[];
  readonly totals: SystemTotals;
}

/** What step() returns: the advanced sim and the snapshot of the tick it ran. */
export interface StepResult {
  readonly sim: Sim;
  readonly snapshot: Snapshot;
}
