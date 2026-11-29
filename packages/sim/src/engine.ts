// Fixed-timestep simulation engine. Pure functions over plain data:
// createSim builds the initial state, step advances it by one tick and
// returns the new state together with an immutable snapshot.

import { simDefaults } from "@uptown/content";
import { topologicalOrder, validateTopology } from "./topology";
import { validateTraffic } from "./traffic";
import {
  REQUEST_TYPES,
  type Edge,
  type NodeInstance,
  type NodeMetrics,
  type RequestType,
  type Sim,
  type SimConfig,
  type SimConfigInput,
  type Snapshot,
  type StepResult,
  type Topology,
  type Traffic,
  type TrafficMix,
} from "./types";
import { createRng } from "./rng";
import { serveQueue } from "./queue";
import { callShares, routeServed } from "./routing";

/** Builds a simulation at tick 0. Throws TopologyError for an invalid or cyclic topology. */
export function createSim(topology: Topology, config: SimConfigInput): Sim {
  const fullConfig: SimConfig = {
    ticksPerSecond: simDefaults.ticksPerSecond.value,
    ...config,
  };
  if (
    !Number.isInteger(fullConfig.ticksPerSecond) ||
    fullConfig.ticksPerSecond < 1
  ) {
    throw new RangeError(
      `ticksPerSecond must be a positive whole number, got ${fullConfig.ticksPerSecond}`,
    );
  }
  validateTopology(topology);
  return Object.freeze({
    topology,
    config: Object.freeze(fullConfig),
    order: Object.freeze(topologicalOrder(topology)),
    tick: 0,
    rng: createRng(fullConfig.seed),
    queues: Object.freeze(
      Object.fromEntries(
        topology.nodes.map((n) => [n.id, Object.freeze(emptyMix())]),
      ),
    ),
    abandoned: Object.freeze(
      Object.fromEntries(
        topology.nodes.map((n) => [n.id, Object.freeze(emptyMix())]),
      ),
    ),
    // Before the first tick nothing has been measured: an idle node answers
    // in its own service time. A chain d calls deep reaches its idle
    // response within d ticks.
    responseMs: Object.freeze(
      Object.fromEntries(
        topology.nodes.map((n) => [n.id, n.spec.serviceTimeMs]),
      ),
    ),
  });
}

/**
 * Advances the simulation by one fixed tick under the given traffic (the
 * load offered from outside during this tick). Does not modify its inputs.
 * Throws TrafficError if the traffic names an unknown node or a bad rate.
 */
export function step(sim: Sim, traffic: Traffic): StepResult {
  const { topology, config, order } = sim;
  const tick = sim.tick + 1;
  validateTraffic(topology, traffic);

  const nodesById = new Map(topology.nodes.map((n) => [n.id, n]));
  const outgoing = new Map<string, Edge[]>(
    topology.nodes.map((n) => [n.id, []]),
  );
  for (const edge of topology.edges) outgoing.get(edge.from)?.push(edge);

  const arrivals = new Map<string, Record<RequestType, number>>(
    topology.nodes.map((n) => [n.id, emptyMix()]),
  );
  // Abandoned load: requests whose caller already gave up (and counted them
  // as errors) while they were in a sync call. They still take capacity and
  // queue space downstream, but never count as throughput or errors again.
  const abandonedArrivals = new Map<string, Record<RequestType, number>>(
    topology.nodes.map((n) => [n.id, emptyMix()]),
  );
  let offeredRate = 0;
  for (const ingress of traffic) {
    const mix = arrivals.get(ingress.to);
    for (const type of REQUEST_TYPES) {
      const rate = ingress.rates[type] ?? 0;
      offeredRate += rate;
      if (mix !== undefined) mix[type] += rate;
    }
  }

  // Latency of the path so far, per node and request type, accumulated from
  // upstream: traffic-weighted for p50, worst path for p99 (see SystemTotals).
  const upstream = new Map<string, Record<RequestType, PathLatency>>(
    topology.nodes.map((n) => [n.id, emptyPaths()]),
  );
  for (const ingress of traffic) {
    const paths = upstream.get(ingress.to);
    for (const type of REQUEST_TYPES) {
      if (paths !== undefined)
        addPath(paths[type], ingress.rates[type] ?? 0, 0, 0);
    }
  }

  const dtSeconds = 1 / config.ticksPerSecond;
  const queues: Record<string, TrafficMix> = {};
  const abandoned: Record<string, TrafficMix> = {};
  const responseMs: Record<string, number> = {};
  const served = new Map<string, Served>();
  const done: PathLatency = { weight: 0, p50Sum: 0, p99Max: 0 };
  let errorRate = 0;
  let costPerHour = 0;

  for (const id of order) {
    const node = nodesById.get(id);
    const arrival = arrivals.get(id);
    const abandonedArrival = abandonedArrivals.get(id);
    const paths = upstream.get(id);
    if (
      node === undefined ||
      arrival === undefined ||
      abandonedArrival === undefined ||
      paths === undefined
    )
      continue; // order comes from topology

    const edges = outgoing.get(id) ?? [];
    const queued = sim.queues[id] ?? emptyMix();
    const queuedAbandoned = sim.abandoned[id] ?? emptyMix();
    // Of the requests at the node, the share that calls each edge. Sync
    // calls hold the thread for the downstream's response time as measured
    // on the previous tick (the one-tick lag, CLAUDE.md), up to the node's
    // own timeout, when it gives up and frees the thread.
    const shares = callShares(
      mapMix(
        (t) =>
          queued[t] +
          queuedAbandoned[t] +
          (arrival[t] + abandonedArrival[t]) * dtSeconds,
      ),
      edges,
    );
    const syncCallMs = edges.reduce(
      (sum, edge, i) =>
        isSync(edge) ? sum + shares[i]! * (sim.responseMs[edge.to] ?? 0) : sum,
      0,
    );
    const downstreamMs = Math.min(node.spec.timeoutMs, syncCallMs);

    const result = serveNode(
      node,
      { live: arrival, abandoned: abandonedArrival },
      { live: queued, abandoned: queuedAbandoned },
      downstreamMs,
      dtSeconds,
    );
    queues[id] = result.atNode.live;
    abandoned[id] = result.atNode.abandoned;
    responseMs[id] = result.responseMs;
    served.set(id, { metrics: result.metrics, shares, edges });
    errorRate += result.metrics.errorRate;
    costPerHour += result.metrics.costPerHour;

    // Abandoned work goes on downstream as abandoned load: requests the node
    // gave up on mid-call along its sync edges (those are the calls it
    // made), and abandoned requests it served along every edge, as for any
    // request. Abandoned work that ends here just stops.
    const abandonedOut = [
      routeServed(result.midCall, edges.filter(isSync)).forwarded,
      routeServed(result.abandonedOnward, edges).forwarded,
    ];
    for (const forwarded of abandonedOut) {
      for (const [to, rates] of forwarded) {
        const target = abandonedArrivals.get(to);
        if (target === undefined) continue;
        for (const type of REQUEST_TYPES) target[type] += rates[type];
      }
    }

    // Forward served traffic downstream; what no edge accepts is complete.
    const { forwarded, completed } = routeServed(result.served, edges);
    // The node's own part of the latency: its p50/p99 include the time spent
    // in sync calls, which the downstream nodes on the path add themselves.
    const p50Ms = result.metrics.p50Ms - downstreamMs;
    const p99Ms = result.metrics.p99Ms - downstreamMs;
    const pathP50 = (t: RequestType) => meanP50(paths[t]) + p50Ms;
    const pathP99 = (t: RequestType) => paths[t].p99Max + p99Ms;
    for (const [to, rates] of forwarded) {
      const target = arrivals.get(to);
      const targetPaths = upstream.get(to);
      if (target === undefined || targetPaths === undefined) continue;
      for (const type of REQUEST_TYPES) {
        target[type] += rates[type];
        addPath(targetPaths[type], rates[type], pathP50(type), pathP99(type));
      }
    }
    for (const type of REQUEST_TYPES) {
      addPath(done, completed[type], pathP50(type), pathP99(type));
    }
  }

  const snapshot: Snapshot = Object.freeze({
    tick,
    timeSeconds: tick / config.ticksPerSecond,
    nodes: Object.freeze(withDownstreamErrors(order, served)),
    totals: Object.freeze({
      offeredRate,
      throughput: done.weight,
      errorRate,
      errorFraction:
        done.weight + errorRate > 0 ? errorRate / (done.weight + errorRate) : 0,
      p50Ms: meanP50(done),
      p99Ms: done.p99Max,
      costPerHour,
      costPerMonth: costPerHour * simDefaults.hoursPerMonth.value,
    }),
  });
  // The RNG state is carried along unchanged: nothing in the model draws
  // random numbers yet.
  const next: Sim = Object.freeze({
    ...sim,
    tick,
    queues: Object.freeze(queues),
    abandoned: Object.freeze(abandoned),
    responseMs: Object.freeze(responseMs),
  });
  return Object.freeze({ sim: next, snapshot });
}

/**
 * Runs `ticks` steps and collects every snapshot. Handy for tests and the
 * scenario CLI. `traffic` is either the same load every tick, or a function
 * of the simulated time at the start of each tick, in seconds.
 */
export function run(
  sim: Sim,
  ticks: number,
  traffic: Traffic | ((timeSeconds: number) => Traffic),
): { sim: Sim; snapshots: Snapshot[] } {
  const snapshots: Snapshot[] = [];
  let current = sim;
  for (let i = 0; i < ticks; i++) {
    const load =
      typeof traffic === "function"
        ? traffic(current.tick / current.config.ticksPerSecond)
        : traffic;
    const result = step(current, load);
    snapshots.push(result.snapshot);
    current = result.sim;
  }
  return { sim: current, snapshots };
}

/** What a node did this tick, kept until its downstreams have been served. */
interface Served {
  readonly metrics: Omit<NodeMetrics, "downstreamErrorRate">;
  /** Share of the node's requests calling each edge (callShares). */
  readonly shares: readonly number[];
  readonly edges: readonly Edge[];
}

function isSync(edge: Edge): boolean {
  return (edge.mode ?? "sync") === "sync";
}

/**
 * Adds each node's downstreamErrorRate: its sync calls that failed further
 * down this tick. Walks the topological order backwards so every node's
 * downstreams are known first. A node's failure share is the share of the
 * requests it finished that failed here, plus, of those that did not, the
 * share whose sync calls failed below:
 *
 *   fail_j = own_j + (1 − own_j) × Σ_sync f_e × fail_to(e)
 *
 * This is reporting only: it uses this tick's results, with no lag.
 */
function withDownstreamErrors(
  order: readonly string[],
  served: ReadonlyMap<string, Served>,
): NodeMetrics[] {
  const failShare = new Map<string, number>();
  const result = new Map<string, NodeMetrics>();
  for (let i = order.length - 1; i >= 0; i--) {
    const id = order[i]!;
    const node = served.get(id);
    if (node === undefined) continue;
    const { metrics, shares, edges } = node;
    const finished = metrics.servedRate + metrics.errorRate;
    const own = finished > 0 ? metrics.errorRate / finished : 0;
    const callsFailing = edges.reduce(
      (sum, edge, k) =>
        isSync(edge) ? sum + shares[k]! * (failShare.get(edge.to) ?? 0) : sum,
      0,
    );
    failShare.set(id, own + (1 - own) * callsFailing);
    result.set(
      id,
      Object.freeze({
        ...metrics,
        downstreamErrorRate: metrics.servedRate * callsFailing,
      }),
    );
  }
  return order.flatMap((id) => {
    const m = result.get(id);
    return m === undefined ? [] : [m];
  });
}

/** Latency of the paths reaching a point: traffic weight, weighted p50 sum, worst p99. */
interface PathLatency {
  weight: number;
  p50Sum: number;
  p99Max: number;
}

function emptyPaths(): Record<RequestType, PathLatency> {
  const empty = (): PathLatency => ({ weight: 0, p50Sum: 0, p99Max: 0 });
  return { read: empty(), write: empty(), static: empty() };
}

/** Adds `rate` req/s of traffic whose path so far took p50Ms / p99Ms. */
function addPath(
  into: PathLatency,
  rate: number,
  p50Ms: number,
  p99Ms: number,
): void {
  if (rate <= 0) return;
  into.weight += rate;
  into.p50Sum += rate * p50Ms;
  into.p99Max = Math.max(into.p99Max, p99Ms);
}

function meanP50(paths: PathLatency): number {
  return paths.weight > 0 ? paths.p50Sum / paths.weight : 0;
}

function emptyMix(): Record<RequestType, number> {
  return { read: 0, write: 0, static: 0 };
}

/** A node's live and abandoned requests, by type. */
interface Flows {
  readonly live: TrafficMix;
  readonly abandoned: TrafficMix;
}

/**
 * One node for one tick: runs the queueing model on the node's total load
 * (live and abandoned alike: the servers cannot tell them apart), then
 * splits what happened across the two classes and the request types in
 * proportion to each one's share of what was at the node (present +
 * arrived). Only the live class counts as served or failed; the abandoned
 * class's work is wasted.
 */
function serveNode(
  node: NodeInstance,
  arrival: Flows,
  queued: Flows,
  downstreamMs: number,
  dtSeconds: number,
): {
  metrics: Omit<NodeMetrics, "downstreamErrorRate">;
  /** Live requests served in time, by type. */
  served: TrafficMix;
  /**
   * Requests the node gave up on mid-call, by type: its calls go on
   * downstream as abandoned load. Live ones count as errors here; abandoned
   * ones already had.
   */
  midCall: TrafficMix;
  /** Abandoned requests the node served, which go on downstream like any other. */
  abandonedOnward: TrafficMix;
  atNode: Flows;
  responseMs: number;
} {
  const { spec, instances } = node;
  const arrivalRate = sumMix(arrival.live) + sumMix(arrival.abandoned);
  const q = serveQueue({
    arrivalRate,
    servers: instances * spec.concurrencyPerInstance,
    serviceTimeMs: spec.serviceTimeMs,
    downstreamMs,
    queueCapacity: spec.queueCapacity,
    timeoutMs: spec.timeoutMs,
    dtSeconds,
    inSystem: sumMix(queued.live) + sumMix(queued.abandoned),
  });

  const waiting = (flow: keyof Flows) =>
    mapMix((t) => queued[flow][t] + arrival[flow][t] * dtSeconds);
  const live = waiting("live");
  const gone = waiting("abandoned");
  const totalWaiting = sumMix(live) + sumMix(gone);
  const share = (mix: TrafficMix) => (t: RequestType) =>
    totalWaiting === 0 ? 0 : mix[t] / totalWaiting;
  const liveShare = share(live);
  const goneShare = share(gone);
  const liveFraction = totalWaiting === 0 ? 1 : sumMix(live) / totalWaiting;
  const goneFraction = 1 - liveFraction;

  // What a sync call here costs its caller. Drops are rejected at once (a
  // simplification: CLAUDE.md); the rest hold the caller for S_eff plus the
  // mean wait, which the timeout caps.
  const dropShare =
    arrivalRate > 0 ? Math.min(1, q.droppedRate / arrivalRate) : 0;
  const responseMs =
    (1 - dropShare) *
    (q.effectiveServiceMs + Math.min(q.waitMs, spec.timeoutMs));

  return {
    served: mapMix((t) => q.servedRate * liveShare(t)),
    midCall: mapMix((t) => q.abandonedRate * (liveShare(t) + goneShare(t))),
    abandonedOnward: mapMix((t) => q.servedRate * goneShare(t)),
    atNode: {
      live: Object.freeze(mapMix((t) => q.inSystem * liveShare(t))),
      abandoned: Object.freeze(mapMix((t) => q.inSystem * goneShare(t))),
    },
    responseMs,
    metrics: Object.freeze({
      nodeId: node.id,
      arrivalRate,
      servedRate: q.servedRate * liveFraction,
      errorRate: q.errorRate * liveFraction,
      // Work the servers did for requests nobody is waiting for.
      wastedRate: (q.servedRate + q.timedOutRate) * goneFraction,
      utilization: q.utilization,
      queueDepth: q.queueDepth,
      p50Ms: q.p50Ms,
      p99Ms: q.p99Ms,
      costPerHour: instances * spec.costPerInstanceHour,
      downstreamMs,
      effectiveServiceMs: q.effectiveServiceMs,
      responseMs,
    }),
  };
}

function sumMix(mix: TrafficMix): number {
  return REQUEST_TYPES.reduce((sum, t) => sum + mix[t], 0);
}

function mapMix(f: (type: RequestType) => number): Record<RequestType, number> {
  return { read: f("read"), write: f("write"), static: f("static") };
}
