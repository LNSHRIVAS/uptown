// Fixed-timestep simulation engine. Pure functions over plain data:
// createSim builds the initial state, step advances it by one tick and
// returns the new state together with an immutable snapshot.

import { simDefaults } from "@uptown/content";
import { topologicalOrder, validateTopology } from "./topology";
import { validateTraffic } from "./traffic";
import {
  REQUEST_TYPES,
  type ArrivalBucket,
  type Edge,
  type NodeInstance,
  type NodeMetrics,
  type DownstreamPath,
  type RequestType,
  type ResponsePath,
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
import { serveQueue, timeoutShare } from "./queue";
import { mixServiceTimeMs, serversOf } from "./service";
import { callShares, carries, routeEdges, weightOf } from "./routing";
import {
  addArrivals,
  expireBefore,
  oldestAgeMs,
  pullRate,
  takeOldest,
} from "./broker";
import { TopologyError } from "./topology";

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
    jobs: Object.freeze(
      Object.fromEntries(
        topology.nodes.map((n) => [n.id, Object.freeze(emptyMix())]),
      ),
    ),
    messageArrivals: Object.freeze(
      Object.fromEntries(topology.nodes.map((n) => [n.id, Object.freeze([])])),
    ),
    // Before the first tick nothing has been measured: an idle node answers
    // in its own service time. A chain d calls deep reaches its idle
    // response within d ticks.
    responseMs: Object.freeze(
      Object.fromEntries(
        topology.nodes.map((n) => [n.id, n.spec.serviceTimeMs]),
      ),
    ),
    responsePaths: Object.freeze(
      Object.fromEntries(
        topology.nodes.map((n) => {
          const idle = Object.freeze([
            Object.freeze({
              share: 1,
              ms: n.spec.serviceTimeMs,
              outcome: "answered" as const,
            }),
          ]);
          return [
            n.id,
            Object.freeze({ read: idle, write: idle, static: idle }),
          ];
        }),
      ),
    ),
  });
}

/** Whether a node is down: flagged down, or running no instances. */
export function isDown(node: NodeInstance): boolean {
  return node.down === true || node.instances === 0;
}

/**
 * Marks a node down (or back up) from the next tick on, for outages and
 * recoveries during a run. Returns a new Sim; the old one is unchanged.
 * The queue state carries over: a node that goes down loses what it held
 * on its next tick. A node with 0 instances stays down either way.
 */
export function setNodeDown(sim: Sim, nodeId: string, down: boolean): Sim {
  return patchNode(sim, nodeId, { down }, "mark", "down");
}

/**
 * Adds (or drops) the indexes a node's queries need, from the next tick on:
 * the player's "add an index". Every query profile with an indexed version
 * then runs as that one (NodeInstance.indexed). Returns a new Sim; the old
 * one is unchanged. The queue state carries over, so a backlog built up
 * without the index drains at the new, faster rate.
 */
export function setNodeIndexed(
  sim: Sim,
  nodeId: string,
  indexed: boolean,
): Sim {
  return patchNode(sim, nodeId, { indexed }, "index", "");
}

/**
 * Sets how many instances a node runs, from the next tick on: the player's
 * "add a server" or "remove one". A whole number ≥ 0; 0 takes the node
 * down (isDown) and it bills nothing. Returns a new Sim; the old one is
 * unchanged. The queue state carries over: a backlog built up on too few
 * servers drains at the new capacity, and one held on more servers than
 * remain waits for the ones left.
 */
export function setNodeInstances(
  sim: Sim,
  nodeId: string,
  instances: number,
): Sim {
  if (!Number.isInteger(instances) || instances < 0) {
    throw new TopologyError(
      `Node "${nodeId}" must have a whole number of instances ≥ 0, got ${instances}`,
    );
  }
  return patchNode(sim, nodeId, { instances }, "resize", "");
}

/**
 * Turns dropping stale requests on (or off) for a node, from the next tick
 * on: the player's rack-timeout (ComponentSpec.dropStaleRequests). The node's
 * spec is copied with the setting, so other nodes of the same component keep
 * theirs. Returns a new Sim; the old one is unchanged. Requests it already
 * holds stay; with the setting on, the share that cannot start within the
 * timeout is turned away from the next tick.
 */
export function setNodeDropStale(
  sim: Sim,
  nodeId: string,
  dropStaleRequests: boolean,
): Sim {
  return patchNode(
    sim,
    nodeId,
    (n) => ({ spec: Object.freeze({ ...n.spec, dropStaleRequests }) }),
    "configure",
    "",
  );
}

/**
 * Sets a node's hit rate, 0–1, from the next tick on (NodeInstance.hitRate,
 * in place of its component's default): the player's cache hit rate
 * slider, standing in for a bigger cache or a longer TTL until the hit
 * rate follows from the working set. Returns a new Sim; the old one is
 * unchanged. The queue state carries over, so a database backlog built up
 * on a low hit rate drains at the new miss rate.
 */
export function setNodeHitRate(sim: Sim, nodeId: string, hitRate: number): Sim {
  if (!(Number.isFinite(hitRate) && hitRate >= 0 && hitRate <= 1)) {
    throw new TopologyError(
      `Node "${nodeId}" must have a hitRate between 0 and 1, got ${hitRate}`,
    );
  }
  return patchNode(sim, nodeId, { hitRate }, "set the hit rate of", "");
}

function patchNode(
  sim: Sim,
  nodeId: string,
  patch:
    | Partial<Pick<NodeInstance, "down" | "indexed" | "instances" | "hitRate">>
    | ((node: NodeInstance) => Pick<NodeInstance, "spec">),
  verb: string,
  suffix: string,
): Sim {
  if (!sim.topology.nodes.some((n) => n.id === nodeId)) {
    throw new TopologyError(
      `Cannot ${verb} unknown node "${nodeId}"${suffix === "" ? "" : ` ${suffix}`}`,
    );
  }
  const topology: Topology = Object.freeze({
    ...sim.topology,
    nodes: Object.freeze(
      sim.topology.nodes.map((n) =>
        n.id === nodeId
          ? Object.freeze({
              ...n,
              ...(typeof patch === "function" ? patch(n) : patch),
            })
          : n,
      ),
    ),
  });
  return Object.freeze({ ...sim, topology });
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
  // A health-checking node (a load balancer) only routes to targets that
  // are up; the weights re-split over them. Other nodes send regardless.
  // A broker's consumer holds at most servers × deliveryBatch messages (it
  // receives them in batches), so that is all the waiting room it has: the
  // wait there can only fluctuate within it, and the rest of the backlog
  // waits at the broker (CLAUDE.md, Message queue).
  const waitingRoom = new Map<string, number>(
    topology.nodes.map((n) => [n.id, n.spec.queueCapacity]),
  );
  for (const edge of topology.edges) {
    const from = nodesById.get(edge.from);
    const to = nodesById.get(edge.to);
    if (from?.spec.broker !== true || to === undefined) continue;
    waitingRoom.set(
      to.id,
      Math.min(
        waitingRoom.get(to.id) ?? to.spec.queueCapacity,
        Math.max(1, serversOf(to) * (from.spec.deliveryBatch ?? 1)),
      ),
    );
  }
  const edgesOf = (node: NodeInstance): readonly Edge[] => {
    const all = outgoing.get(node.id) ?? [];
    return node.spec.healthChecks
      ? all.filter((e) => {
          const target = nodesById.get(e.to);
          return target !== undefined && !isDown(target);
        })
      : all;
  };

  const arrivals = new Map<string, Record<RequestType, number>>(
    topology.nodes.map((n) => [n.id, emptyMix()]),
  );
  // Jobs: work handed along an async edge or accepted by a broker. The
  // request that caused it was answered there; the job goes on as its own
  // class, counted under totals.jobs, never as throughput.
  const jobArrivals = new Map<string, Record<RequestType, number>>(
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

  // What each node's callers told it this tick (see `tell` below).
  const told = new Map<string, Told>(
    topology.nodes.map((n) => [n.id, emptyTold()]),
  );

  const dtSeconds = 1 / config.ticksPerSecond;
  const fromSeconds = sim.tick / config.ticksPerSecond;
  const toSeconds = tick / config.ticksPerSecond;
  const queues: Record<string, TrafficMix> = {};
  const jobs: Record<string, TrafficMix> = {};
  const abandoned: Record<string, TrafficMix> = {};
  const messageArrivals: Record<string, readonly ArrivalBucket[]> = {};
  const responseMs: Record<string, number> = {};
  const responsePaths: Record<string, PathsByType> = {};
  const served = new Map<string, Served>();
  const done: PathLatency = emptyPath();
  let errorRate = 0;
  let costPerHour = 0;
  const jobTotals = {
    enqueuedRate: 0,
    completedRate: 0,
    errorRate: 0,
    inSystem: 0,
    oldestMessageAgeMs: 0,
  };

  const addTo = (
    into: Map<string, Record<RequestType, number>>,
    to: string,
    rates: TrafficMix,
  ) => {
    const target = into.get(to);
    if (target === undefined) return;
    for (const type of REQUEST_TYPES) target[type] += rates[type];
  };
  // What each edge carried this tick, by class (Snapshot.edges). Reporting
  // only: the flows themselves go through addTo above.
  const edgeIndex = new Map(topology.edges.map((e, i) => [e, i]));
  const edgeFlows = topology.edges.map(() => ({
    liveRate: 0,
    jobRate: 0,
    abandonedRate: 0,
  }));
  const carried = (
    edge: Edge,
    kind: "liveRate" | "jobRate" | "abandonedRate",
    rates: TrafficMix,
  ) => {
    const i = edgeIndex.get(edge);
    if (i !== undefined) edgeFlows[i]![kind] += sumMix(rates);
  };

  for (const id of order) {
    const node = nodesById.get(id);
    const paths = upstream.get(id);
    const arrival: Flows | undefined = (() => {
      const live = arrivals.get(id);
      const job = jobArrivals.get(id);
      const gone = abandonedArrivals.get(id);
      return live === undefined || job === undefined || gone === undefined
        ? undefined
        : { live, jobs: job, abandoned: gone };
    })();
    if (node === undefined || arrival === undefined || paths === undefined)
      continue; // order comes from topology

    const allEdges = outgoing.get(id) ?? [];
    const edges = edgesOf(node);
    const queued: Flows = {
      live: sim.queues[id] ?? emptyMix(),
      jobs: sim.jobs[id] ?? emptyMix(),
      abandoned: sim.abandoned[id] ?? emptyMix(),
    };

    if (node.spec.broker === true) {
      // A broker's consumers pull at their own pace: each edge's share is
      // what its consumer can take this tick (consumerPull).
      const backlogMix = mapMix(
        (t) =>
          queued.jobs[t] +
          (arrival.live[t] + arrival.jobs[t] + arrival.abandoned[t]) *
            dtSeconds,
      );
      const pulls = edges.map((edge) => {
        const target = nodesById.get(edge.to);
        return target === undefined
          ? 0
          : consumerPull(
              sim,
              target,
              edgesOf(target),
              backlogMix,
              node.spec.deliveryBatch ?? 1,
              waitingRoom.get(target.id) ?? target.spec.queueCapacity,
              dtSeconds,
            );
      });
      const result = serveBroker(
        node,
        arrival,
        queued.jobs,
        sim.messageArrivals[id] ?? [],
        edges,
        pulls,
        { dtSeconds, fromSeconds, toSeconds },
      );
      queues[id] = Object.freeze(emptyMix());
      abandoned[id] = Object.freeze(emptyMix());
      jobs[id] = result.backlog;
      messageArrivals[id] = result.buckets;
      responseMs[id] = result.metrics.responseMs;
      responsePaths[id] = result.paths;
      errorRate += result.metrics.errorRate - result.metrics.jobErrorRate;
      costPerHour += result.metrics.costPerHour;
      jobTotals.enqueuedRate += result.metrics.enqueuedRate;
      jobTotals.errorRate += result.metrics.jobErrorRate;
      jobTotals.oldestMessageAgeMs = Math.max(
        jobTotals.oldestMessageAgeMs,
        result.metrics.oldestMessageAgeMs,
      );
      result.delivered.forEach((rates, i) => {
        addTo(jobArrivals, edges[i]!.to, rates);
        carried(edges[i]!, "jobRate", rates);
      });
      // The enqueue is the answer: the requests end here.
      for (const type of REQUEST_TYPES) {
        addPath(
          done,
          result.answered[type],
          meanP50(paths[type]) + result.metrics.p50Ms,
          worstP99(paths[type]) + result.metrics.p99Ms,
        );
      }
      // Decoupled: a broker's consumers' failures are not its callers'.
      served.set(id, { metrics: result.metrics, shares: [], edges: [] });
      continue;
    }

    // Types some edge accepts but whose accepting targets are all down:
    // nowhere to send them, so they fail here (a 503 from the balancer).
    const unroutable = REQUEST_TYPES.filter(
      (t) =>
        allEdges.some((e) => carries(e, t)) &&
        !edges.some((e) => carries(e, t)),
    );
    // A down fail-open node (a cache) is bypassed: no work, no hits, its
    // callers go straight on to what is behind it.
    const bypassed = isDown(node) && node.spec.failOpen === true;
    const calls = callTimes(
      sim,
      node,
      edges,
      mapMix(
        (t) =>
          queued.live[t] +
          queued.jobs[t] +
          queued.abandoned[t] +
          (arrival.live[t] + arrival.jobs[t] + arrival.abandoned[t]) *
            dtSeconds,
      ),
    );
    const { shares, ways } = calls;

    const result = withUnroutableFailed(
      bypassed
        ? serveBypassed(node, arrival, queued, edges, calls, dtSeconds)
        : isDown(node)
          ? serveDownNode(node, arrival, queued, dtSeconds)
          : serveNode(
              node,
              arrival,
              queued,
              edges,
              calls,
              waitingRoom.get(id) ?? node.spec.queueCapacity,
              dtSeconds,
            ),
      unroutable,
    );
    queues[id] = result.atNode.live;
    jobs[id] = result.atNode.jobs;
    abandoned[id] = result.atNode.abandoned;
    messageArrivals[id] = Object.freeze([]);
    responseMs[id] = result.responseMs;
    responsePaths[id] = compactByType(result.paths);
    errorRate += result.metrics.errorRate - result.metrics.jobErrorRate;
    jobTotals.errorRate += result.metrics.jobErrorRate;
    costPerHour += result.metrics.costPerHour;

    // Which way each flow leaves. Per-path timeouts sort a node's requests
    // by path: those bound for a slow one are likelier to time out (the
    // node's `late` weights). And its callers' timeouts already did: of the
    // requests its callers sent in time, the share bound to be answered
    // here (a hit) can differ from its own hit rate, and it applies what
    // they told it (`told`). Abandoned load goes by the node's own split.
    const answeredGroup = mapMix(
      (t) =>
        ways.answered[t] +
        edges.reduce((s, e, i) => (isSync(e) ? s : s + ways.perEdge[i]![t]), 0),
    );
    const heard = told.get(id);
    const liveHint = mapMix((t) =>
      hintedShare(
        heard?.live[t],
        arrival.live[t] + arrival.jobs[t],
        answeredGroup[t],
      ),
    );
    const goneHint = mapMix((t) =>
      hintedShare(heard?.gone[t], arrival.abandoned[t], answeredGroup[t]),
    );
    const okWays = hintWays(
      result.late?.ok ?? ways,
      edges,
      liveHint,
      answeredGroup,
    );
    const lateWays = hintWays(
      result.late?.timedOut ?? ways,
      edges,
      liveHint,
      answeredGroup,
    );
    const goneWays = hintWays(ways, edges, goneHint, answeredGroup);
    // Tells each sync edge's target what share of what it is sent is bound
    // for one of its answered paths: as this node's timeouts sorted it, or
    // else the target's own split.
    const tell = (
      i: number,
      kind: keyof Told,
      rates: TrafficMix,
      sorted: readonly Partial<TrafficMix>[] | undefined,
    ) => {
      const edge = edges[i]!;
      if (!isSync(edge)) return;
      const target = told.get(edge.to);
      if (target === undefined) return;
      const targetPaths = pathsOf(sim, edge.to);
      for (const t of REQUEST_TYPES) {
        if (rates[t] <= 0) continue;
        const share =
          sorted?.[i]?.[t] ?? answeredShareOf(targetPaths[t], () => 1);
        if (share === undefined) continue;
        target[kind][t].answered += rates[t] * share;
        target[kind][t].rate += rates[t];
      }
    };

    // Abandoned work goes on downstream as abandoned load: requests that
    // timed out here (the node still works on them and makes their calls),
    // and abandoned requests it served, along every edge, as for any
    // request. Abandoned work that ends here just stops.
    const timedOut = splitFlow(result.midCall, lateWays);
    const goneOn = splitFlow(result.abandonedOnward, goneWays);
    timedOut.perEdge.forEach((rates, i) => {
      addTo(abandonedArrivals, edges[i]!.to, rates);
      carried(edges[i]!, "abandonedRate", rates);
      tell(i, "gone", rates, result.late?.toldLate);
    });
    goneOn.perEdge.forEach((rates, i) => {
      addTo(abandonedArrivals, edges[i]!.to, rates);
      carried(edges[i]!, "abandonedRate", rates);
      tell(i, "gone", rates, undefined);
    });

    // The node's own part of the latency: its p50/p99 include the time spent
    // in sync calls, which the downstream nodes on the path add themselves.
    const p50Ms = result.metrics.p50Ms - result.metrics.downstreamMs;
    const p99Ms = result.metrics.p99Ms - result.metrics.downstreamMs;
    const pathP50 = (t: RequestType) => meanP50(paths[t]) + p50Ms;
    const pathP99 = (t: RequestType) => worstP99(paths[t]) + p99Ms;

    // Live requests: along a sync edge they go on, and the caller waits;
    // along an async edge the request is answered here and its work goes on
    // as a job. What no edge accepts (or a hit) is complete here.
    const live = splitFlow(result.served, okWays);
    const enqueued = emptyMix();
    live.perEdge.forEach((rates, i) => {
      const edge = edges[i]!;
      if (isSync(edge)) {
        addTo(arrivals, edge.to, rates);
        carried(edge, "liveRate", rates);
        tell(i, "live", rates, result.late?.toldOk);
        const targetPaths = upstream.get(edge.to);
        if (targetPaths === undefined) return;
        for (const type of REQUEST_TYPES)
          addPath(targetPaths[type], rates[type], pathP50(type), pathP99(type));
      } else {
        addTo(jobArrivals, edge.to, rates);
        carried(edge, "jobRate", rates);
        for (const type of REQUEST_TYPES) enqueued[type] += rates[type];
      }
    });
    for (const type of REQUEST_TYPES) {
      const answered = live.completed[type] + enqueued[type];
      addPath(done, answered, pathP50(type), pathP99(type));
    }

    // Jobs go on along every edge as jobs; those that end here are done.
    const job = splitFlow(result.jobsServed, okWays);
    job.perEdge.forEach((rates, i) => {
      addTo(jobArrivals, edges[i]!.to, rates);
      carried(edges[i]!, "jobRate", rates);
      tell(i, "live", rates, result.late?.toldOk);
    });

    const enqueuedRate = sumMix(enqueued);
    const jobCompletedRate = sumMix(job.completed);
    jobTotals.enqueuedRate += enqueuedRate;
    jobTotals.completedRate += jobCompletedRate;
    served.set(id, {
      metrics: Object.freeze({
        ...result.metrics,
        completedRate: sumMix(live.completed) + enqueuedRate + jobCompletedRate,
        jobCompletedRate,
        enqueuedRate,
      }),
      shares,
      edges,
    });
  }

  // Jobs delivered by a broker to a node earlier in the order than itself
  // cannot happen (order is topological), so every job arrival was served.
  for (const id of order) {
    const held = jobs[id];
    if (held !== undefined) jobTotals.inSystem += sumMix(held);
  }

  const snapshot: Snapshot = Object.freeze({
    tick,
    timeSeconds: toSeconds,
    nodes: Object.freeze(withDownstreamErrors(order, served)),
    edges: Object.freeze(
      topology.edges.map((e, i) =>
        Object.freeze({ from: e.from, to: e.to, ...edgeFlows[i]! }),
      ),
    ),
    totals: Object.freeze({
      offeredRate,
      throughput: done.weight,
      errorRate,
      errorFraction:
        done.weight + errorRate > 0 ? errorRate / (done.weight + errorRate) : 0,
      p50Ms:
        done.weight >= simDefaults.minMeasuredRate.value ? meanP50(done) : null,
      p99Ms:
        done.weight >= simDefaults.minMeasuredRate.value
          ? worstP99(done)
          : null,
      costPerHour,
      costPerMonth: costPerHour * simDefaults.hoursPerMonth.value,
      jobs: Object.freeze(jobTotals),
    }),
  });
  // The RNG state is carried along unchanged: nothing in the model draws
  // random numbers yet.
  const next: Sim = Object.freeze({
    ...sim,
    tick,
    queues: Object.freeze(queues),
    jobs: Object.freeze(jobs),
    abandoned: Object.freeze(abandoned),
    messageArrivals: Object.freeze(messageArrivals),
    responseMs: Object.freeze(responseMs),
    responsePaths: Object.freeze(responsePaths),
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

/**
 * A node's metrics as the engine works with them: its latency always a
 * number (the queue model's), made null only when published (published).
 */
type Measured = Omit<NodeMetrics, "p50Ms" | "p99Ms"> & {
  readonly p50Ms: number;
  readonly p99Ms: number;
};

/** The metrics serving a node produces; the engine adds the routing ones. */
type ServedMetrics = Omit<
  Measured,
  "downstreamErrorRate" | "completedRate" | "jobCompletedRate" | "enqueuedRate"
>;

/** What a node did this tick, kept until its downstreams have been served. */
interface Served {
  readonly metrics: Omit<Measured, "downstreamErrorRate">;
  /** Share of the node's requests calling each edge (callShares). */
  readonly shares: readonly number[];
  readonly edges: readonly Edge[];
}

const NO_HITS: Partial<TrafficMix> = Object.freeze({});

/**
 * The share of each request type a node answers itself: its hit rate (its
 * own, else its component's) for the types it caches (reads by default, as
 * for a cache; static requests for a CDN). Other types always go on.
 */
function answeredHere(node: NodeInstance): Partial<TrafficMix> {
  const h = node.hitRate ?? node.spec.hitRate ?? 0;
  if (h === 0) return NO_HITS;
  const types = node.spec.cachedTypes ?? DEFAULT_CACHED_TYPES;
  return Object.freeze(
    Object.fromEntries(types.map((t) => [t, h])),
  ) as Partial<TrafficMix>;
}

const DEFAULT_CACHED_TYPES: readonly RequestType[] = Object.freeze(["read"]);

/**
 * How long a node's requests wait on its sync calls, from the downstreams'
 * response paths on the previous tick (the one-tick lag, CLAUDE.md), for
 * requests in the proportions of `mix`. A request of type t either calls
 * nothing (a hit, an async edge, a type no edge takes: 0 ms) or goes along
 * a sync edge e (share f_e,t = (1 − h_t) × w_e / W_t) and then takes one of
 * the target's paths for t. A sync caller's slots are held on each path
 * for its time, up to its own timeout, when it gives up and frees the
 * thread: D = Σ_k p_k × min(d_k, T).
 * Cache-aside (spec.aside): the node's own work ends with the lookup; what
 * it forwards is really its caller's own call, so it holds none of its
 * slots (D = 0) and the wait, uncapped, goes into the R its callers see.
 */
function callTimes(
  sim: Sim,
  node: NodeInstance,
  edges: readonly Edge[],
  mix: TrafficMix,
): Calls {
  // Outcome routing: the share of each type the node answers itself (a
  // cache's hits). Those complete here and call nothing downstream.
  const hits = isDown(node) ? NO_HITS : answeredHere(node);
  const shares = callShares(mix, edges, hits);
  const ways = waysOut(edges, hits);
  const edgePaths = edges.map((edge) =>
    isSync(edge) ? pathsOf(sim, edge.to) : NO_CALL_BY_TYPE,
  );
  // By type: no call, or each sync edge's target's paths for that type.
  const pathsByType = mapPaths((t) => [
    { share: ways.answered[t], ms: 0 },
    ...edges.flatMap((edge, i) =>
      isSync(edge)
        ? edgePaths[i]![t].map((p) => ({
            share: ways.perEdge[i]![t] * p.share,
            ms: p.ms,
          }))
        : [],
    ),
  ]);
  const total = sumMix(mix);
  const paths: DownstreamPath[] =
    total > 0
      ? REQUEST_TYPES.flatMap((t) =>
          pathsByType[t].map((p) => ({
            share: (mix[t] / total) * p.share,
            ms: p.ms,
          })),
        )
      : [{ share: 1, ms: 0 }];
  const aside = node.spec.aside === true;
  const timeout = node.spec.timeoutMs;
  const callMs = paths.reduce(
    (sum, p) => sum + p.share * (aside ? p.ms : Math.min(timeout, p.ms)),
    0,
  );
  return {
    hits,
    shares,
    ways,
    paths,
    pathsByType,
    edgePaths,
    callMs,
    downstreamMs: isDown(node) || aside ? 0 : callMs,
    forwardedWaitMs: aside && !isDown(node) ? callMs : 0,
  };
}

/** A node's sync calls this tick, from callTimes. */
interface Calls {
  readonly hits: Partial<TrafficMix>;
  /** Share of the node's requests calling each edge (callShares). */
  readonly shares: number[];
  /** How each type splits between answered here and each edge. */
  readonly ways: Ways;
  /** The ways a request goes below this node, over the mix, with their times (uncapped). */
  readonly paths: readonly DownstreamPath[];
  /** The same by type: each type's shares sum to 1. */
  readonly pathsByType: Readonly<
    Record<RequestType, readonly DownstreamPath[]>
  >;
  /** Each edge's target's response paths, by type (one 0 ms path for an async edge). */
  readonly edgePaths: readonly PathsByType[];
  /** Mean time in calls: capped per path at the timeout, except for cache-aside. */
  readonly callMs: number;
  /** D: what holds the node's threads (0 for cache-aside and down nodes). */
  readonly downstreamMs: number;
  /** A cache-aside node's forwarded wait, which its callers spend. */
  readonly forwardedWaitMs: number;
}

type PathsByType = Readonly<Record<RequestType, readonly ResponsePath[]>>;

/**
 * How each request type leaves a node: the share it answers itself (its
 * hits, or all of a type no edge takes) and the share along each edge, by
 * weight (the split routeEdges makes). Per type they sum to 1.
 */
interface Ways {
  readonly answered: TrafficMix;
  readonly perEdge: readonly TrafficMix[];
}

function waysOut(edges: readonly Edge[], hits: Partial<TrafficMix>): Ways {
  const accepting = mapMix((t) =>
    edges.reduce((sum, e) => (carries(e, t) ? sum + weightOf(e) : sum), 0),
  );
  const answered = mapMix((t) => (accepting[t] > 0 ? (hits[t] ?? 0) : 1));
  return {
    answered,
    perEdge: edges.map((e) =>
      mapMix((t) =>
        carries(e, t) && accepting[t] > 0
          ? ((1 - answered[t]) * weightOf(e)) / accepting[t]
          : 0,
      ),
    ),
  };
}

const NO_CALL: readonly ResponsePath[] = Object.freeze([
  Object.freeze({ share: 1, ms: 0, outcome: "answered" as const }),
]);
const NO_CALL_BY_TYPE: PathsByType = Object.freeze({
  read: NO_CALL,
  write: NO_CALL,
  static: NO_CALL,
});

/** A node's response paths from the last tick (its mean as one path if it has none). */
function pathsOf(sim: Sim, id: string): PathsByType {
  const known = sim.responsePaths[id];
  if (known !== undefined) return known;
  const one = [
    { share: 1, ms: sim.responseMs[id] ?? 0, outcome: "answered" as const },
  ];
  return { read: one, write: one, static: one };
}

function mapPaths<P>(f: (type: RequestType) => P[]): Record<RequestType, P[]> {
  return { read: f("read"), write: f("write"), static: f("static") };
}

/**
 * Merges paths of the same outcome and time and drops empty ones, then
 * merges the two of the same outcome closest in time until at most
 * maxResponsePaths are left. Merging is share-weighted, so the mean
 * (responseMs) is kept.
 */
function compactPaths(paths: readonly ResponsePath[]): readonly ResponsePath[] {
  const sorted = paths
    .filter((p) => p.share > 0)
    .map((p) => ({ ...p }))
    .sort((a, b) =>
      a.outcome === b.outcome ? a.ms - b.ms : a.outcome < b.outcome ? -1 : 1,
    );
  const merged: {
    share: number;
    ms: number;
    outcome: ResponsePath["outcome"];
  }[] = [];
  for (const p of sorted) {
    const last = merged.at(-1);
    if (last !== undefined && last.outcome === p.outcome && last.ms === p.ms)
      last.share += p.share;
    else merged.push(p);
  }
  const max = Math.max(
    Object.keys(OUTCOMES).length,
    simDefaults.maxResponsePaths.value,
  );
  while (merged.length > max) {
    let k = -1;
    for (let i = 0; i < merged.length - 1; i++) {
      if (merged[i]!.outcome !== merged[i + 1]!.outcome) continue;
      const gap = merged[i + 1]!.ms - merged[i]!.ms;
      if (k < 0 || gap < merged[k + 1]!.ms - merged[k]!.ms) k = i;
    }
    if (k < 0) break;
    const a = merged[k]!;
    const b = merged[k + 1]!;
    const share = a.share + b.share;
    merged.splice(k, 2, {
      share,
      ms: (a.share * a.ms + b.share * b.ms) / share,
      outcome: a.outcome,
    });
  }
  if (merged.length === 0) return NO_CALL;
  return Object.freeze(merged.map((p) => Object.freeze(p)));
}

const OUTCOMES: Readonly<Record<ResponsePath["outcome"], true>> = {
  answered: true,
  forwarded: true,
  refused: true,
};

function compactByType(
  paths: Record<RequestType, ResponsePath[]>,
): PathsByType {
  return Object.freeze(mapPaths((t) => [...compactPaths(paths[t])]));
}

/**
 * The rate, msg/s, a broker's consumer pulls this tick (broker.pullRate),
 * from the consumer's state at the start of the tick: what it holds, and
 * its S and D for the mix it holds plus the broker's backlog. A down
 * consumer pulls nothing, so the messages wait; a broker behind a broker
 * takes everything. Simplification: traffic reaching the consumer from
 * elsewhere this tick is not counted.
 */
function consumerPull(
  sim: Sim,
  consumer: NodeInstance,
  consumerEdges: readonly Edge[],
  backlogMix: TrafficMix,
  deliveryBatch: number,
  queueCapacity: number,
  dtSeconds: number,
): number {
  if (isDown(consumer)) return 0;
  if (consumer.spec.broker === true) return Number.POSITIVE_INFINITY;
  const id = consumer.id;
  const held = mapMix(
    (t) =>
      (sim.queues[id]?.[t] ?? 0) +
      (sim.jobs[id]?.[t] ?? 0) +
      (sim.abandoned[id]?.[t] ?? 0),
  );
  const mix = mapMix((t) => held[t] + backlogMix[t]);
  return pullRate(
    {
      servers: serversOf(consumer),
      serviceTimeMs: mixServiceTimeMs(consumer, mix),
      downstreamMs: callTimes(sim, consumer, consumerEdges, mix).downstreamMs,
      queueCapacity,
      inSystem: sumMix(held),
    },
    deliveryBatch,
    dtSeconds,
  );
}

/**
 * A broker for one tick (CLAUDE.md, "Message queue"). It accepts what
 * reaches it at once, up to its queueCapacity of backlog (the rest is
 * refused); a live request it accepts is answered (the enqueue is the
 * answer) and becomes a job, like an abandoned one, whose message was sent
 * all the same. Its consumers pull up to `pulls` (by edge) from the
 * backlog, oldest first, and messages older than the retention period
 * (timeoutMs) expire as job errors. A down broker refuses new messages but
 * keeps its backlog (it is durable) without delivering any.
 */
function serveBroker(
  node: NodeInstance,
  arrival: Flows,
  backlog: TrafficMix,
  buckets: readonly ArrivalBucket[],
  edges: readonly Edge[],
  pulls: readonly number[],
  time: { dtSeconds: number; fromSeconds: number; toSeconds: number },
): {
  metrics: Omit<Measured, "downstreamErrorRate">;
  /** Live requests answered here, by type, req/s. */
  answered: TrafficMix;
  /** Jobs handed to each edge's consumer, by type, req/s. */
  delivered: TrafficMix[];
  backlog: TrafficMix;
  buckets: readonly ArrivalBucket[];
  /** How a sync call to the broker went: accepted in S, or refused at once. */
  paths: PathsByType;
} {
  const { spec } = node;
  const { dtSeconds, fromSeconds, toSeconds } = time;
  const down = isDown(node);
  const arrivalRate =
    sumMix(arrival.live) + sumMix(arrival.jobs) + sumMix(arrival.abandoned);
  const held = sumMix(backlog);
  // What fits: arrivals beyond the free backlog space are refused, a share
  // of each class alike. A down broker refuses everything.
  const offered = arrivalRate * dtSeconds;
  const room = Math.max(0, spec.queueCapacity - held);
  const refusedShare = down
    ? 1
    : offered > 0
      ? Math.max(0, offered - room) / offered
      : 0;
  const keep = 1 - refusedShare;
  const accepted = mapMix(
    (t) => (arrival.live[t] + arrival.jobs[t] + arrival.abandoned[t]) * keep,
  );
  const answered = mapMix((t) => arrival.live[t] * keep);
  let mix = mapMix((t) => backlog[t] + accepted[t] * dtSeconds);
  let ages = addArrivals(
    buckets,
    fromSeconds,
    toSeconds,
    sumMix(accepted) * dtSeconds,
  );

  // Delivery: the consumers pull, each edge at its consumer's rate, over
  // the types its edges carry. Oldest first: the head of the backlog.
  const pulling = edges.map((_, i) => (down ? 0 : Math.max(0, pulls[i] ?? 0)));
  const unlimited = pulling.some((p) => p === Number.POSITIVE_INFINITY);
  const weights = pulling.map((p) =>
    unlimited ? (p === Number.POSITIVE_INFINITY ? 1 : 0) : p,
  );
  const pullEdges = edges.flatMap((edge, i) =>
    weights[i]! > 0 ? [{ ...edge, weight: weights[i]! }] : [],
  );
  const routable = (t: RequestType) => pullEdges.some((e) => carries(e, t));
  const available = REQUEST_TYPES.reduce(
    (sum, t) => (routable(t) ? sum + mix[t] : sum),
    0,
  );
  const totalPull = unlimited
    ? Number.POSITIVE_INFINITY
    : weights.reduce((a, b) => a + b, 0);
  const deliverRate = Math.min(available / dtSeconds, totalPull);
  const deliveredMix = mapMix((t) =>
    routable(t) && available > 0 ? (mix[t] / available) * deliverRate : 0,
  );
  const routed = routeEdges(deliveredMix, pullEdges);
  const delivered = edges.map(() => emptyMix());
  let k = 0;
  edges.forEach((_, i) => {
    if (weights[i]! > 0) delivered[i] = routed.perEdge[k++]!;
  });
  mix = mapMix((t) => Math.max(0, mix[t] - deliveredMix[t] * dtSeconds));
  ages = takeOldest(ages, deliverRate * dtSeconds);

  // Retention: messages older than timeoutMs are deleted unprocessed.
  const { buckets: kept, expired } = expireBefore(
    ages,
    toSeconds - spec.timeoutMs / MS_PER_SECOND,
  );
  const remaining = sumMix(mix);
  const expiredShare = remaining > 0 ? Math.min(1, expired / remaining) : 0;
  mix = mapMix((t) => mix[t] * (1 - expiredShare));
  const left = sumMix(mix);

  const liveRate = sumMix(arrival.live);
  const jobRate = sumMix(arrival.jobs);
  const jobErrorRate =
    jobRate * refusedShare + (remaining * expiredShare) / dtSeconds;
  const capacity = (serversOf(node) * MS_PER_SECOND) / spec.serviceTimeMs;
  const oldestMessageAgeMs = left > 0 ? oldestAgeMs(kept, toSeconds) : 0;
  return {
    answered,
    delivered,
    backlog: Object.freeze(mix),
    buckets: left > 0 ? kept : Object.freeze([]),
    paths: Object.freeze(
      mapPaths(() => [
        ...compactPaths([
          {
            share: down ? 0 : keep,
            ms: spec.serviceTimeMs,
            outcome: "answered",
          },
          { share: down ? 1 : refusedShare, ms: 0, outcome: "refused" },
        ]),
      ]),
    ),
    metrics: Object.freeze({
      nodeId: node.id,
      down,
      arrivalRate,
      servedRate: (liveRate + jobRate) * keep,
      completedRate: sumMix(answered),
      errorRate: liveRate * refusedShare + jobErrorRate,
      jobErrorRate,
      jobCompletedRate: 0,
      enqueuedRate: (liveRate + sumMix(arrival.abandoned)) * keep,
      oldestMessageAgeMs,
      wastedRate: 0,
      utilization: down || capacity <= 0 ? 0 : arrivalRate / capacity,
      queueDepth: left,
      // Accepting takes S; the broker scales with its load, so nothing
      // queues for it (the backlog waits for the consumers, not for it).
      p50Ms: down ? 0 : spec.serviceTimeMs,
      p99Ms: down ? 0 : spec.serviceTimeMs,
      costPerHour: costOf(node, down ? 0 : arrivalRate * keep),
      downstreamMs: 0,
      effectiveServiceMs: spec.serviceTimeMs,
      responseMs: down ? 0 : keep * spec.serviceTimeMs,
      inCall: 0,
    }),
  };
}

/**
 * A node's running cost per hour: its instances, plus `requestRate`
 * (req/s) at its per-request price (costPerMillionRequests).
 */
function costOf(node: NodeInstance, requestRate: number): number {
  const perMillion = node.spec.costPerMillionRequests ?? 0;
  return (
    node.instances * node.spec.costPerInstanceHour +
    (requestRate * SECONDS_PER_HOUR * perMillion) / REQUESTS_PER_MILLION
  );
}

const MS_PER_SECOND = 1_000;
const SECONDS_PER_HOUR = 3_600;
const REQUESTS_PER_MILLION = 1_000_000;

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
    // No latency to report without successful requests behind it.
    const measured = metrics.servedRate >= simDefaults.minMeasuredRate.value;
    result.set(
      id,
      Object.freeze({
        ...metrics,
        p50Ms: measured ? metrics.p50Ms : null,
        p99Ms: measured ? metrics.p99Ms : null,
        downstreamErrorRate: metrics.servedRate * callsFailing,
      }),
    );
  }
  return order.flatMap((id) => {
    const m = result.get(id);
    return m === undefined ? [] : [m];
  });
}

/**
 * Latency of the paths reaching a point: traffic weight, weighted p50 sum,
 * and the worst p99, over the paths carrying at least minMeasuredRate
 * (p99Max) and over all of them (p99Any).
 */
interface PathLatency {
  weight: number;
  p50Sum: number;
  p99Max: number;
  p99Any: number;
  measured: boolean;
}

function emptyPath(): PathLatency {
  return { weight: 0, p50Sum: 0, p99Max: 0, p99Any: 0, measured: false };
}

function emptyPaths(): Record<RequestType, PathLatency> {
  return { read: emptyPath(), write: emptyPath(), static: emptyPath() };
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
  into.p99Any = Math.max(into.p99Any, p99Ms);
  if (rate >= simDefaults.minMeasuredRate.value) {
    into.p99Max = Math.max(into.p99Max, p99Ms);
    into.measured = true;
  }
}

/**
 * The worst p99 of the paths: of those that complete a measurable rate (a
 * trickle leaking out of a draining queue does not set the tail), or of
 * all of them if none does.
 */
function worstP99(paths: PathLatency): number {
  return paths.measured ? paths.p99Max : paths.p99Any;
}

function meanP50(paths: PathLatency): number {
  return paths.weight > 0 ? paths.p50Sum / paths.weight : 0;
}

function emptyMix(): Record<RequestType, number> {
  return { read: 0, write: 0, static: 0 };
}

/** What serving one node for one tick produced (see serveNode). */
type NodeResult = ReturnType<typeof serveNode>;

/**
 * A down node serves nothing. Every live request and job that arrives
 * fails at once (connection refused), and so does every one it held: those
 * are lost as it goes down. Abandoned load just stops, as its callers
 * already counted it. A call to it returns at once, so it holds no
 * caller's thread. Requests it had already handed downstream are not here:
 * they finish at the downstream (a simplification, CLAUDE.md: the flow
 * cannot tell whose they are), and its threads stop holding calls.
 */
function serveDownNode(
  node: NodeInstance,
  arrival: Flows,
  queued: Flows,
  dtSeconds: number,
): NodeResult {
  const { spec } = node;
  const empty = Object.freeze(emptyMix());
  const jobErrorRate = sumMix(arrival.jobs) + sumMix(queued.jobs) / dtSeconds;
  return {
    served: emptyMix(),
    jobsServed: emptyMix(),
    midCall: emptyMix(),
    abandonedOnward: emptyMix(),
    atNode: { live: empty, jobs: empty, abandoned: empty },
    responseMs: 0,
    paths: mapPaths(() => [{ share: 1, ms: 0, outcome: "refused" }]),
    metrics: Object.freeze({
      nodeId: node.id,
      down: isDown(node),
      arrivalRate:
        sumMix(arrival.live) + sumMix(arrival.jobs) + sumMix(arrival.abandoned),
      servedRate: 0,
      errorRate:
        sumMix(arrival.live) + sumMix(queued.live) / dtSeconds + jobErrorRate,
      jobErrorRate,
      oldestMessageAgeMs: 0,
      wastedRate: 0,
      utilization: 0,
      queueDepth: 0,
      p50Ms: 0,
      p99Ms: 0,
      costPerHour: costOf(node, 0),
      downstreamMs: 0,
      effectiveServiceMs: spec.serviceTimeMs,
      responseMs: 0,
      inCall: 0,
    }),
  };
}

/**
 * A down fail-open node (a cache) is bypassed: its callers treat it as a
 * miss and go straight to what is behind it. A flow simplification: the
 * caller really makes that fallback call itself, but here the traffic
 * passes through the node, which does no work, queues nothing and fails
 * nothing. Everything that reaches it, and what it held when it went down,
 * goes on along its edges this tick; a sync call to it holds the caller for
 * the calls behind it (D), so R = D. Types none of its edges accept have
 * nothing to fall back on and fail here. Its instances still bill.
 */
function serveBypassed(
  node: NodeInstance,
  arrival: Flows,
  queued: Flows,
  edges: readonly Edge[],
  calls: Calls,
  dtSeconds: number,
): NodeResult {
  const downstreamMs = calls.callMs;
  const timeout = node.spec.timeoutMs;
  const aside = node.spec.aside === true;
  const empty = Object.freeze(emptyMix());
  const routable = (t: RequestType) => edges.some((e) => carries(e, t));
  const passing = (key: keyof Flows) =>
    mapMix((t) =>
      routable(t) ? arrival[key][t] + queued[key][t] / dtSeconds : 0,
    );
  const failing = (key: keyof Flows) =>
    REQUEST_TYPES.reduce(
      (sum, t) =>
        routable(t) ? sum : sum + arrival[key][t] + queued[key][t] / dtSeconds,
      0,
    );
  const live = passing("live");
  const jobsPassing = passing("jobs");
  const jobErrorRate = failing("jobs");
  return {
    served: live,
    jobsServed: jobsPassing,
    midCall: emptyMix(),
    abandonedOnward: passing("abandoned"),
    atNode: { live: empty, jobs: empty, abandoned: empty },
    responseMs: downstreamMs,
    // Its callers wait on the paths behind it, as if it were not there.
    // Types it can send nowhere fail at once.
    paths: mapPaths((t): ResponsePath[] => [
      ...(routable(t)
        ? []
        : [{ share: 1, ms: 0, outcome: "refused" as const }]),
      ...edges.flatMap((e, i) =>
        isSync(e)
          ? (calls.edgePaths[i] ?? NO_CALL_BY_TYPE)[t].map(
              (p): ResponsePath => ({
                share: calls.ways.perEdge[i]![t] * p.share,
                ms: aside ? p.ms : Math.min(timeout, p.ms),
                outcome: "forwarded",
              }),
            )
          : [],
      ),
    ]),
    metrics: Object.freeze({
      nodeId: node.id,
      down: true,
      arrivalRate:
        sumMix(arrival.live) + sumMix(arrival.jobs) + sumMix(arrival.abandoned),
      servedRate: sumMix(live) + sumMix(jobsPassing),
      errorRate: failing("live") + jobErrorRate,
      jobErrorRate,
      oldestMessageAgeMs: 0,
      wastedRate: 0,
      utilization: 0,
      queueDepth: 0,
      p50Ms: downstreamMs,
      p99Ms: downstreamMs,
      costPerHour: costOf(node, 0),
      downstreamMs,
      effectiveServiceMs: downstreamMs,
      responseMs: downstreamMs,
      inCall: 0,
    }),
  };
}

/**
 * Fails, at the node, the live requests and jobs it served of types it has
 * nowhere to send (a health-checking node whose targets for them are all
 * down).
 */
function withUnroutableFailed(
  result: NodeResult,
  unroutable: readonly RequestType[],
): NodeResult {
  if (unroutable.length === 0) return result;
  const sum = (mix: TrafficMix) =>
    unroutable.reduce((total, t) => total + mix[t], 0);
  const failedLive = sum(result.served);
  const failedJobs = sum(result.jobsServed);
  const keep = (mix: TrafficMix) =>
    mapMix((t) => (unroutable.includes(t) ? 0 : mix[t]));
  return {
    ...result,
    served: keep(result.served),
    jobsServed: keep(result.jobsServed),
    metrics: Object.freeze({
      ...result.metrics,
      servedRate: result.metrics.servedRate - failedLive - failedJobs,
      errorRate: result.metrics.errorRate + failedLive + failedJobs,
      jobErrorRate: result.metrics.jobErrorRate + failedJobs,
    }),
  };
}

/** A node's live requests, jobs and abandoned requests, by type. */
interface Flows {
  readonly live: TrafficMix;
  readonly jobs: TrafficMix;
  readonly abandoned: TrafficMix;
}

/**
 * One node for one tick: runs the queueing model on the node's total load
 * (live, jobs and abandoned alike: the servers cannot tell them apart),
 * then splits what happened across the three classes and the request types
 * in proportion to each one's share of what was at the node (present +
 * arrived). Live requests and jobs count as served or failed; the
 * abandoned class's work is wasted.
 */
function serveNode(
  node: NodeInstance,
  arrival: Flows,
  queued: Flows,
  edges: readonly Edge[],
  calls: Calls,
  queueCapacity: number,
  dtSeconds: number,
): {
  metrics: ServedMetrics;
  /** Live requests served in time, by type. */
  served: TrafficMix;
  /** Jobs served in time, by type. */
  jobsServed: TrafficMix;
  /**
   * Requests that timed out here, by type: the node still worked on them,
   * so their calls go on downstream as abandoned load. Live ones and jobs
   * count as errors here; abandoned ones already had.
   */
  midCall: TrafficMix;
  /** Abandoned requests the node served, which go on downstream like any other. */
  abandonedOnward: TrafficMix;
  atNode: Flows;
  responseMs: number;
  /** How a sync call to this node went, by type (see Sim.responsePaths). */
  paths: Record<RequestType, ResponsePath[]>;
  /**
   * Per-path timeouts make the outcome depend on the way out: requests
   * bound for a slow path time out more. How those served in time (`ok`:
   * served, jobsServed) and those that timed out (midCall) leave, as
   * weights by type, with what each sync edge's target is told about them
   * (Late). Undefined: the node's ways out as they are.
   */
  late?: Late;
} {
  const { spec } = node;
  const { downstreamMs, forwardedWaitMs, ways } = calls;
  const aside = spec.aside === true;
  const arrivalRate =
    sumMix(arrival.live) + sumMix(arrival.jobs) + sumMix(arrival.abandoned);
  const waiting = (flow: keyof Flows) =>
    mapMix((t) => queued[flow][t] + arrival[flow][t] * dtSeconds);
  const live = waiting("live");
  const job = waiting("jobs");
  const gone = waiting("abandoned");
  // S follows the request mix at the node (carried over and arriving, every
  // class alike): a write-heavy backlog keeps it high until it drains. See
  // mixServiceTimeMs.
  const serviceTimeMs = mixServiceTimeMs(
    node,
    mapMix((t) => live[t] + job[t] + gone[t]),
  );
  const q = serveQueue({
    arrivalRate,
    servers: serversOf(node),
    serviceTimeMs,
    downstreamMs,
    // A cache-aside node holds none of the calls behind it, so its own
    // timeout covers its lookup alone.
    downstreamPaths: aside ? undefined : calls.paths,
    queueCapacity,
    timeoutMs: spec.timeoutMs,
    dropStale: spec.dropStaleRequests === true,
    dtSeconds,
    inSystem:
      sumMix(queued.live) + sumMix(queued.jobs) + sumMix(queued.abandoned),
  });

  const totalWaiting = sumMix(live) + sumMix(job) + sumMix(gone);
  const share = (mix: TrafficMix) => (t: RequestType) =>
    totalWaiting === 0 ? 0 : mix[t] / totalWaiting;
  const liveShare = share(live);
  const jobShare = share(job);
  const goneShare = share(gone);
  const fraction = (mix: TrafficMix, empty: number) =>
    totalWaiting === 0 ? empty : sumMix(mix) / totalWaiting;
  const liveFraction = fraction(live, 1);
  const jobFraction = fraction(job, 0);
  const goneFraction = fraction(gone, 0);

  // Per-path timeouts: the share of requests leaving now that time out, by
  // way out and type. A request answered here or sent along an async edge
  // waits on no call, so it fails when its wait passes T; one sent along a
  // sync edge fails when its wait passes T − d on the target's path it
  // takes (a path slower than T always fails). Cache-aside: no call holds
  // the node, so every way out is like the first.
  const exceeds = (callMs: number) =>
    timeoutShare(q.fifoWaitMs, q.randomWaitMs, spec.timeoutMs - callMs);
  const lateHere = exceeds(0);
  const holds = (edge: Edge) => !aside && isSync(edge);
  const lateOf = (p: DownstreamPath) => exceeds(p.ms);
  const lateOnEdge = edges.map((edge, i) =>
    mapMix((t) =>
      holds(edge)
        ? (calls.edgePaths[i] ?? NO_CALL_BY_TYPE)[t].reduce(
            (sum, p) => sum + p.share * lateOf(p),
            0,
          )
        : lateHere,
    ),
  );
  const late = mapMix(
    (t) =>
      ways.answered[t] * lateHere +
      edges.reduce(
        (sum, _, i) => sum + ways.perEdge[i]![t] * lateOnEdge[i]![t],
        0,
      ),
  );
  const outflowRate = q.servedRate + q.timedOutRate;
  const served = mapMix((t) => outflowRate * liveShare(t) * (1 - late[t]));
  const jobsServed = mapMix((t) => outflowRate * jobShare(t) * (1 - late[t]));
  const timedOutLive = mapMix((t) => outflowRate * liveShare(t) * late[t]);
  const timedOutJobs = mapMix((t) => outflowRate * jobShare(t) * late[t]);
  // Of the drops, each class's share alike.
  const droppedLive = q.droppedRate * liveFraction;
  const droppedJobs = q.droppedRate * jobFraction;

  // What a sync call here costs its caller. Drops are rejected at once (a
  // simplification: CLAUDE.md); the rest hold the caller for S_eff plus the
  // mean wait, which the timeout caps. A cache-aside node adds the wait on
  // what it forwards (forwardedWaitMs), which its caller really spends on
  // its own call behind it; this node's timeout does not cap that.
  const dropShare =
    arrivalRate > 0 ? Math.min(1, q.droppedRate / arrivalRate) : 0;
  const ownMs = serviceTimeMs + Math.min(q.waitMs, spec.timeoutMs);
  const responseMs =
    (1 - dropShare) *
    (q.effectiveServiceMs +
      Math.min(q.waitMs, spec.timeoutMs) +
      forwardedWaitMs);
  // The same by type and path: the drops at 0, answered here (or along an
  // async edge) in its own time, or forwarded: its own time plus each path
  // of the target's (capped at the timeout for a sync caller, which gives
  // up then; uncapped for cache-aside, whose caller waits on it).
  const paths = mapPaths((t): ResponsePath[] => {
    const up = 1 - dropShare;
    const answeredShare =
      ways.answered[t] +
      edges.reduce(
        (sum, e, i) => (isSync(e) ? sum : sum + ways.perEdge[i]![t]),
        0,
      );
    return [
      { share: dropShare, ms: 0, outcome: "refused" },
      { share: up * answeredShare, ms: ownMs, outcome: "answered" },
      ...edges.flatMap((e, i) =>
        isSync(e)
          ? (calls.edgePaths[i] ?? NO_CALL_BY_TYPE)[t].map(
              (p): ResponsePath => ({
                share: up * ways.perEdge[i]![t] * p.share,
                ms: ownMs + (aside ? p.ms : Math.min(spec.timeoutMs, p.ms)),
                outcome: "forwarded",
              }),
            )
          : [],
      ),
    ];
  });

  // Does any way out time out differently from the rest?
  const uniform = lateOnEdge.every((m) =>
    REQUEST_TYPES.every((t) => m[t] === lateHere),
  );
  // What each target is told: of the requests sent to it in time (and of
  // those that timed out here), the share that took one of its answered
  // paths rather than one it forwarded. A hit is likelier in time than a
  // miss stuck behind a slow database.
  const toldOk = edges.map((e, i) =>
    mapOptional((t) =>
      holds(e)
        ? answeredShareOf(calls.edgePaths[i]![t], (p) => 1 - lateOf(p))
        : undefined,
    ),
  );
  const toldLate = edges.map((e, i) =>
    mapOptional((t) =>
      holds(e) ? answeredShareOf(calls.edgePaths[i]![t], lateOf) : undefined,
    ),
  );

  return {
    served,
    jobsServed,
    midCall: mapMix((t) => timedOutLive[t] + timedOutJobs[t]),
    // Abandoned work all goes on, by the node's own split: nobody waits for
    // it, so timing out again changes nothing.
    abandonedOnward: mapMix((t) => outflowRate * goneShare(t)),
    atNode: {
      live: Object.freeze(mapMix((t) => q.inSystem * liveShare(t))),
      jobs: Object.freeze(mapMix((t) => q.inSystem * jobShare(t))),
      abandoned: Object.freeze(mapMix((t) => q.inSystem * goneShare(t))),
    },
    responseMs,
    paths,
    late: uniform
      ? undefined
      : {
          ok: weighWays(ways, lateHere, lateOnEdge, (x) => 1 - x),
          timedOut: weighWays(ways, lateHere, lateOnEdge, (x) => x),
          toldOk,
          toldLate,
        },
    metrics: Object.freeze({
      nodeId: node.id,
      down: isDown(node),
      arrivalRate,
      servedRate: sumMix(served) + sumMix(jobsServed),
      errorRate:
        droppedLive + droppedJobs + sumMix(timedOutLive) + sumMix(timedOutJobs),
      jobErrorRate: droppedJobs + sumMix(timedOutJobs),
      oldestMessageAgeMs: 0,
      // Work the servers did for requests nobody is waiting for.
      wastedRate: outflowRate * goneFraction,
      utilization: q.utilization,
      queueDepth: q.queueDepth,
      p50Ms: q.p50Ms,
      p99Ms: q.p99Ms,
      costPerHour: costOf(node, arrivalRate),
      downstreamMs,
      effectiveServiceMs: q.effectiveServiceMs,
      responseMs,
      inCall: q.inCall,
    }),
  };
}

/**
 * How a node's requests leave once its per-path timeouts have sorted them
 * (see serveNode): the ways out re-weighted for those in time and those
 * late, and per sync edge and type, the answered share its target is told
 * (undefined: nothing to tell, the target's own split stands).
 */
interface Late {
  readonly ok: Ways;
  readonly timedOut: Ways;
  readonly toldOk: readonly Partial<TrafficMix>[];
  readonly toldLate: readonly Partial<TrafficMix>[];
}

/** The ways out, each weighted by keep(its late share). Not normalized. */
function weighWays(
  ways: Ways,
  lateHere: number,
  lateOnEdge: readonly TrafficMix[],
  keep: (lateShare: number) => number,
): Ways {
  return {
    answered: mapMix((t) => ways.answered[t] * keep(lateHere)),
    perEdge: ways.perEdge.map((w, i) =>
      mapMix((t) => w[t] * keep(lateOnEdge[i]![t])),
    ),
  };
}

function mapOptional(
  f: (type: RequestType) => number | undefined,
): Partial<TrafficMix> {
  const out: Partial<Record<RequestType, number>> = {};
  for (const t of REQUEST_TYPES) {
    const v = f(t);
    if (v !== undefined) out[t] = v;
  }
  return out;
}

/** What a node's callers told it, by kind of flow and type (see step). */
interface Told {
  readonly live: Record<RequestType, { answered: number; rate: number }>;
  readonly gone: Record<RequestType, { answered: number; rate: number }>;
}

function emptyTold(): Told {
  const one = () => ({ answered: 0, rate: 0 });
  return {
    live: { read: one(), write: one(), static: one() },
    gone: { read: one(), write: one(), static: one() },
  };
}

/**
 * The share of a type's arrivals bound to be answered at the node: what
 * its callers told it for the part they sent, and the node's own split
 * (`own`) for the rest (traffic from outside, jobs from a broker).
 */
function hintedShare(
  heard: { answered: number; rate: number } | undefined,
  arrivalRate: number,
  own: number,
): number {
  if (heard === undefined || heard.rate <= 0) return own;
  const all = Math.max(arrivalRate, heard.rate);
  const share = (heard.answered + (all - heard.rate) * own) / all;
  return Math.min(1, Math.max(0, share));
}

/**
 * The ways out with the answered group (answered here, or along an async
 * edge) scaled to `answered` and the sync edges to the rest, by type.
 */
function hintWays(
  ways: Ways,
  edges: readonly Edge[],
  answered: TrafficMix,
  own: TrafficMix,
): Ways {
  const scale = mapMix((t) =>
    own[t] > 0 && own[t] < 1 ? answered[t] / own[t] : 1,
  );
  const rest = mapMix((t) =>
    own[t] > 0 && own[t] < 1 ? (1 - answered[t]) / (1 - own[t]) : 1,
  );
  return {
    answered: mapMix((t) => ways.answered[t] * scale[t]),
    perEdge: ways.perEdge.map((w, i) =>
      mapMix((t) => w[t] * (isSync(edges[i]!) ? rest[t] : scale[t])),
    ),
  };
}

/** Splits rates by type over the ways out, by weight: what completes here and what each edge carries. */
function splitFlow(
  rates: TrafficMix,
  ways: Ways,
): {
  completed: Record<RequestType, number>;
  perEdge: Record<RequestType, number>[];
} {
  const completed = emptyMix();
  const perEdge = ways.perEdge.map(() => emptyMix());
  for (const t of REQUEST_TYPES) {
    const rate = rates[t];
    if (rate === 0) continue;
    const total = ways.answered[t] + ways.perEdge.reduce((s, w) => s + w[t], 0);
    if (total <= 0) {
      completed[t] += rate;
      continue;
    }
    completed[t] += (rate * ways.answered[t]) / total;
    ways.perEdge.forEach((w, i) => {
      perEdge[i]![t] += (rate * w[t]) / total;
    });
  }
  return { completed, perEdge };
}

/**
 * Of a node's paths for one type, weighted by `weight`, the share that it
 * answered itself rather than forwarded (refused paths left out).
 * Undefined when there are none.
 */
function answeredShareOf(
  paths: readonly ResponsePath[],
  weight: (p: ResponsePath) => number,
): number | undefined {
  let answered = 0;
  let all = 0;
  for (const p of paths) {
    if (p.outcome === "refused") continue;
    const w = p.share * weight(p);
    all += w;
    if (p.outcome === "answered") answered += w;
  }
  return all > 0 ? answered / all : undefined;
}

function sumMix(mix: TrafficMix): number {
  return REQUEST_TYPES.reduce((sum, t) => sum + mix[t], 0);
}

function mapMix(f: (type: RequestType) => number): Record<RequestType, number> {
  return { read: f("read"), write: f("write"), static: f("static") };
}
