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
  let offeredRate = 0;
  for (const ingress of traffic) {
    const mix = arrivals.get(ingress.to);
    for (const type of REQUEST_TYPES) {
      const rate = ingress.rates[type] ?? 0;
      offeredRate += rate;
      if (mix !== undefined) mix[type] += rate;
    }
  }

  const dtSeconds = 1 / config.ticksPerSecond;
  const queues: Record<string, TrafficMix> = {};
  const nodeMetrics: NodeMetrics[] = [];
  let completedRate = 0;
  let errorRate = 0;
  let costPerHour = 0;

  for (const id of order) {
    const node = nodesById.get(id);
    const arrival = arrivals.get(id);
    if (node === undefined || arrival === undefined) continue; // order comes from topology

    const result = serveNode(
      node,
      arrival,
      sim.queues[id] ?? emptyMix(),
      dtSeconds,
    );
    queues[id] = result.atNode;
    nodeMetrics.push(result.metrics);
    errorRate += result.metrics.errorRate;
    costPerHour += result.metrics.costPerHour;

    // Forward each type's served rate, split evenly across the edges that
    // accept it. A type with no accepting edge has finished its path here.
    const edges = outgoing.get(id) ?? [];
    for (const type of REQUEST_TYPES) {
      const rate = result.served[type];
      if (rate === 0) continue;
      const accepting = edges.filter((e) => carries(e, type));
      if (accepting.length === 0) {
        completedRate += rate;
        continue;
      }
      const share = rate / accepting.length;
      for (const edge of accepting) {
        const target = arrivals.get(edge.to);
        if (target !== undefined) target[type] += share;
      }
    }
  }

  const snapshot: Snapshot = Object.freeze({
    tick,
    timeSeconds: tick / config.ticksPerSecond,
    nodes: Object.freeze(nodeMetrics),
    totals: Object.freeze({
      offeredRate,
      completedRate,
      errorRate,
      costPerHour,
    }),
  });
  // The RNG state is carried along unchanged: nothing in the model draws
  // random numbers yet.
  const next: Sim = Object.freeze({
    ...sim,
    tick,
    queues: Object.freeze(queues),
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

function emptyMix(): Record<RequestType, number> {
  return { read: 0, write: 0, static: 0 };
}

function carries(edge: Edge, type: RequestType): boolean {
  return (
    edge.filter === undefined || edge.filter === "all" || edge.filter === type
  );
}

/**
 * One node for one tick: runs the queueing model on the node's total load,
 * then splits served and still-present requests across request types in
 * proportion to each type's share of what was at the node (present + arrived).
 */
function serveNode(
  node: NodeInstance,
  arrival: TrafficMix,
  queued: TrafficMix,
  dtSeconds: number,
): { metrics: NodeMetrics; served: TrafficMix; atNode: TrafficMix } {
  const { spec, instances } = node;
  const arrivalRate = sumMix(arrival);
  const q = serveQueue({
    arrivalRate,
    servers: instances * spec.concurrencyPerInstance,
    serviceTimeMs: spec.serviceTimeMs,
    queueCapacity: spec.queueCapacity,
    timeoutMs: spec.timeoutMs,
    dtSeconds,
    inSystem: sumMix(queued),
  });

  const waiting = mapMix((t) => queued[t] + arrival[t] * dtSeconds);
  const totalWaiting = sumMix(waiting);
  const share = (t: RequestType) =>
    totalWaiting === 0 ? 0 : waiting[t] / totalWaiting;

  return {
    served: mapMix((t) => q.servedRate * share(t)),
    atNode: Object.freeze(mapMix((t) => q.inSystem * share(t))),
    metrics: Object.freeze({
      nodeId: node.id,
      arrivalRate,
      servedRate: q.servedRate,
      errorRate: q.errorRate,
      utilization: q.utilization,
      queueDepth: q.queueDepth,
      p50Ms: q.p50Ms,
      p99Ms: q.p99Ms,
      costPerHour: instances * spec.costPerInstanceHour,
    }),
  };
}

function sumMix(mix: TrafficMix): number {
  return REQUEST_TYPES.reduce((sum, t) => sum + mix[t], 0);
}

function mapMix(f: (type: RequestType) => number): Record<RequestType, number> {
  return { read: f("read"), write: f("write"), static: f("static") };
}
