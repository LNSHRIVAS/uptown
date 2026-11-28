// Fixed-timestep simulation engine. Pure functions over plain data:
// createSim builds the initial state, step advances it by one tick and
// returns the new state together with an immutable snapshot.

import { simDefaults } from "@uptown/content";
import { topologicalOrder, validateTopology } from "./topology";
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
  type TrafficMix,
} from "./types";
import { createRng } from "./rng";

// Response time is treated as exponential with mean W (CLAUDE.md), so the
// q-th percentile is W × ln(1 / (1 − q)).
const P50_FACTOR = Math.log(2);
const P99_FACTOR = Math.log(100);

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
  });
}

/** Advances the simulation by one fixed tick. Does not modify its input. */
export function step(sim: Sim): StepResult {
  const { topology, config, order } = sim;
  const tick = sim.tick + 1;

  const nodesById = new Map(topology.nodes.map((n) => [n.id, n]));
  const outgoing = new Map<string, Edge[]>(
    topology.nodes.map((n) => [n.id, []]),
  );
  for (const edge of topology.edges) outgoing.get(edge.from)?.push(edge);

  const arrivals = new Map<string, Record<RequestType, number>>(
    topology.nodes.map((n) => [n.id, emptyMix()]),
  );
  let offeredRate = 0;
  for (const ingress of topology.ingress) {
    const mix = arrivals.get(ingress.to);
    for (const type of REQUEST_TYPES) {
      const rate = ingress.rates[type] ?? 0;
      offeredRate += rate;
      if (mix !== undefined) mix[type] += rate;
    }
  }

  const nodeMetrics: NodeMetrics[] = [];
  let completedRate = 0;
  let errorRate = 0;
  let costPerHour = 0;

  for (const id of order) {
    const node = nodesById.get(id);
    const arrival = arrivals.get(id);
    if (node === undefined || arrival === undefined) continue; // order comes from topology

    const result = serveNode(node, arrival);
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
  const next: Sim = Object.freeze({ ...sim, tick });
  return Object.freeze({ sim: next, snapshot });
}

/** Runs `ticks` steps and collects every snapshot. Handy for tests and the scenario CLI. */
export function run(
  sim: Sim,
  ticks: number,
): { sim: Sim; snapshots: Snapshot[] } {
  const snapshots: Snapshot[] = [];
  let current = sim;
  for (let i = 0; i < ticks; i++) {
    const result = step(current);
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
 * One node for one tick, without queueing: a node serves up to its capacity
 * c × μ and fails the excess immediately, and response time is the bare
 * service time S. Queueing delay (M/M/c) and overload backlog come next and
 * will replace this function's internals, not its contract.
 */
function serveNode(
  node: NodeInstance,
  arrival: TrafficMix,
): { metrics: NodeMetrics; served: TrafficMix } {
  const { spec, instances } = node;
  const arrivalRate = REQUEST_TYPES.reduce((sum, t) => sum + arrival[t], 0);
  const capacity = instances * spec.throughputPerInstance;
  const servedRate = Math.min(arrivalRate, capacity);
  // Every type is served in proportion to its share of the arrivals.
  const servedFraction = arrivalRate === 0 ? 0 : servedRate / arrivalRate;
  const served: TrafficMix = {
    read: arrival.read * servedFraction,
    write: arrival.write * servedFraction,
    static: arrival.static * servedFraction,
  };
  const responseMs = spec.serviceTimeMs;

  return {
    served,
    metrics: Object.freeze({
      nodeId: node.id,
      arrivalRate,
      servedRate,
      errorRate: arrivalRate - servedRate,
      utilization: arrivalRate / capacity,
      queueDepth: 0,
      p50Ms: responseMs * P50_FACTOR,
      p99Ms: responseMs * P99_FACTOR,
      costPerHour: instances * spec.costPerInstanceHour,
    }),
  };
}
