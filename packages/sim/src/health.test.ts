// Unhealthy targets: a node can be down (its `down` flag, or 0 instances).
// A health-checking node (a load balancer) stops sending to down targets;
// with none left for a request type, those requests fail at it. Anything
// else that sends to a down node has its requests fail there, fast.

import { describe, expect, it } from "vitest";
import { createSim, run, setNodeDown, step } from "./engine";
import type {
  ComponentSpec,
  Edge,
  NodeInstance,
  NodeMetrics,
  Sim,
  Snapshot,
  Topology,
  Traffic,
} from "./types";

// Test fixtures, not defaults: real component numbers live in @uptown/content.
const lb: ComponentSpec = {
  id: "lb",
  name: "Load balancer",
  concurrencyPerInstance: 1_000, // 1,000 × 1000 / 1 ms: never the bottleneck here
  serviceTimeMs: 1,
  costPerInstanceHour: 0.02,
  queueCapacity: 1_000,
  timeoutMs: 60_000,
  healthChecks: true,
};
const app: ComponentSpec = {
  id: "app",
  name: "App server",
  concurrencyPerInstance: 10, // 10 × 1000 / 50 ms = 200 req/s
  serviceTimeMs: 50,
  costPerInstanceHour: 0.5,
  queueCapacity: 500,
  timeoutMs: 30_000,
};

const node = (
  id: string,
  spec: ComponentSpec,
  extra: Partial<NodeInstance> = {},
): NodeInstance => ({ id, spec, instances: 1, ...extra });

function metrics(s: Snapshot, id: string): NodeMetrics {
  const m = s.nodes.find((n) => n.nodeId === id);
  if (m === undefined) throw new Error(`no metrics for ${id}`);
  return m;
}

function lbTo(
  targets: NodeInstance[],
  edges: Partial<Edge>[] = targets.map(() => ({})),
): Topology {
  return {
    nodes: [node("lb", lb), ...targets],
    edges: targets.map((t, i) => ({ from: "lb", to: t.id, ...edges[i] })),
  };
}

const load = (read: number, write = 0): Traffic => [
  { to: "lb", rates: { read, write } },
];

const settled = (topology: Topology, traffic: Traffic, ticks = 200) =>
  run(createSim(topology, { seed: 1 }), ticks, traffic).snapshots.at(-1)!;

const liveInSystem = (sim: Sim) =>
  Object.values(sim.queues).reduce(
    (sum, mix) => sum + mix.read + mix.write + mix.static,
    0,
  );

describe("load balancer with down targets", () => {
  it("stops sending to a down target and splits its share over the healthy ones", () => {
    const s = settled(
      lbTo([node("a", app), node("b", app), node("c", app, { down: true })]),
      load(120),
    );
    expect(metrics(s, "a").arrivalRate).toBeCloseTo(60, 6);
    expect(metrics(s, "b").arrivalRate).toBeCloseTo(60, 6);
    expect(metrics(s, "c").arrivalRate).toBe(0);
    expect(metrics(s, "c").down).toBe(true);
    expect(metrics(s, "a").down).toBe(false);
    expect(s.totals.errorRate).toBeLessThan(1e-9);
    expect(s.totals.throughput).toBeCloseTo(120, 6);
  });

  it("re-normalizes weights over the targets still up", () => {
    const targets = [node("a", app), node("b", app), node("c", app)];
    const weights = [{ weight: 1 }, { weight: 3 }, { weight: 4 }];
    const all = settled(lbTo(targets, weights), load(80));
    expect(metrics(all, "a").arrivalRate).toBeCloseTo(10, 6);
    expect(metrics(all, "b").arrivalRate).toBeCloseTo(30, 6);
    expect(metrics(all, "c").arrivalRate).toBeCloseTo(40, 6);

    const cDown = settled(
      lbTo([targets[0]!, targets[1]!, { ...targets[2]!, down: true }], weights),
      load(80),
    );
    expect(metrics(cDown, "a").arrivalRate).toBeCloseTo(20, 6);
    expect(metrics(cDown, "b").arrivalRate).toBeCloseTo(60, 6);
  });

  it("treats a node with 0 instances as down, and it costs nothing", () => {
    const s = settled(
      lbTo([node("a", app), node("b", app, { instances: 0 })]),
      load(100),
    );
    expect(metrics(s, "a").arrivalRate).toBeCloseTo(100, 6);
    expect(metrics(s, "b").arrivalRate).toBe(0);
    expect(metrics(s, "b").costPerHour).toBe(0);
    // A node flagged down still runs (and bills) its instances.
    const flagged = settled(
      lbTo([node("a", app), node("b", app, { down: true })]),
      load(100),
    );
    expect(metrics(flagged, "b").costPerHour).toBeCloseTo(0.5);
  });

  it("with no healthy target left, its requests fail at the load balancer", () => {
    const s = settled(
      lbTo([node("a", app, { down: true }), node("b", app, { down: true })]),
      load(90, 10),
    );
    const balancer = metrics(s, "lb");
    expect(balancer.errorRate).toBeCloseTo(100, 6);
    expect(balancer.servedRate).toBeCloseTo(0, 9);
    expect(s.totals.throughput).toBeCloseTo(0, 9);
    expect(s.totals.errorFraction).toBeCloseTo(1, 9);
    // It answers at once: nothing waits on a backend.
    expect(balancer.downstreamMs).toBe(0);
  });

  it("fails only the request types whose accepting targets are all down", () => {
    const s = settled(
      lbTo(
        [node("reads", app, { down: true }), node("writes", app)],
        [{ filter: "read" }, { filter: "write" }],
      ),
      load(60, 40),
    );
    expect(metrics(s, "lb").errorRate).toBeCloseTo(60, 6);
    expect(metrics(s, "writes").arrivalRate).toBeCloseTo(40, 6);
    expect(s.totals.throughput).toBeCloseTo(40, 6);
  });
});

describe("down nodes reached without a health check", () => {
  it("fail every request sent to them, fast, and the caller sees the errors", () => {
    const plain: ComponentSpec = { ...app, id: "front", healthChecks: false };
    const topology: Topology = {
      nodes: [node("front", plain), node("db", app, { down: true })],
      edges: [{ from: "front", to: "db" }],
    };
    const s = run(createSim(topology, { seed: 1 }), 200, [
      { to: "front", rates: { read: 50 } },
    ]).snapshots.at(-1)!;
    const db = metrics(s, "db");
    expect(db.arrivalRate).toBeCloseTo(50, 6);
    expect(db.errorRate).toBeCloseTo(50, 6);
    expect(db.servedRate).toBe(0);
    // Connection refused: the call returns at once and holds no thread.
    expect(db.responseMs).toBe(0);
    expect(metrics(s, "front").downstreamMs).toBe(0);
    expect(metrics(s, "front").downstreamErrorRate).toBeCloseTo(50, 6);
    expect(s.totals.errorRate).toBeCloseTo(50, 6);
    expect(s.totals.throughput).toBeCloseTo(0, 9);
  });
});

describe("setNodeDown", () => {
  // A slow target that holds a queue, so going down loses real requests.
  const slow: ComponentSpec = { ...app, concurrencyPerInstance: 1 }; // 20 req/s
  const topology = lbTo([node("a", slow), node("b", slow)]);

  it("returns a new sim and leaves the old one untouched", () => {
    const sim = createSim(topology, { seed: 1 });
    const down = setNodeDown(sim, "b", true);
    expect(down).not.toBe(sim);
    expect(sim.topology.nodes[2]?.down).toBeUndefined();
    expect(down.topology.nodes[2]?.down).toBe(true);
    expect(() => setNodeDown(sim, "ghost", true)).toThrow(/ghost/);
  });

  it("loses the requests queued at a node as it goes down, and the books still balance", () => {
    // 30 req/s over 2 × 20 req/s: ρ = 0.75 each, then 30 on one: overload.
    const traffic = load(30);
    const dt = 0.1;
    let sim = createSim(topology, { seed: 1 });
    let balance = 0; // Σ (offered − throughput − errors) × dt
    const errorsAtB: number[] = [];
    for (let i = 0; i < 400; i++) {
      if (i === 200) sim = setNodeDown(sim, "b", true);
      if (i === 300) sim = setNodeDown(sim, "b", false);
      const { sim: next, snapshot } = step(sim, traffic);
      sim = next;
      const { offeredRate, throughput, errorRate } = snapshot.totals;
      balance += (offeredRate - throughput - errorRate) * dt;
      errorsAtB.push(metrics(snapshot, "b").errorRate);
    }
    // The tick b went down, what it held failed: a burst of errors.
    expect(errorsAtB[199]).toBeLessThan(1e-9);
    expect(errorsAtB[200]).toBeGreaterThan(1);
    expect(errorsAtB[201]).toBe(0);
    // Requests are conserved: what was offered and did not finish is still in a queue.
    expect(balance).toBeCloseTo(liveInSystem(sim), 6);
  });

  it("while down the other target takes everything; back up, the split returns", () => {
    let sim = createSim(topology, { seed: 1 });
    const traffic = load(16);
    sim = run(sim, 100, traffic).sim;
    sim = setNodeDown(sim, "b", true);
    const down = run(sim, 300, traffic);
    const whileDown = down.snapshots.at(-1)!;
    expect(metrics(whileDown, "a").arrivalRate).toBeCloseTo(16, 3);
    expect(metrics(whileDown, "a").utilization).toBeCloseTo(0.8, 3);
    sim = setNodeDown(down.sim, "b", false);
    const back = run(sim, 300, traffic).snapshots.at(-1)!;
    expect(metrics(back, "a").arrivalRate).toBeCloseTo(8, 3);
    expect(metrics(back, "b").arrivalRate).toBeCloseTo(8, 3);
  });
});
