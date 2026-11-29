// Player actions on a running sim: resizing a node (setNodeInstances),
// turning rack-timeout on or off (setNodeDropStale) and setting a cache's
// hit rate (setNodeHitRate). Like setNodeDown and
// setNodeIndexed they take effect from the next tick and carry the queue
// state over, so a fix shows as a backlog that drains, not a jump.

import { describe, expect, it } from "vitest";
import {
  createSim,
  isDown,
  run,
  setNodeDropStale,
  setNodeHitRate,
  setNodeInstances,
} from "./engine";
import { TopologyError } from "./topology";
import type {
  ComponentSpec,
  NodeMetrics,
  Snapshot,
  Topology,
  Traffic,
} from "./types";

// Test fixtures, not defaults.
const app: ComponentSpec = {
  id: "app",
  name: "App server",
  concurrencyPerInstance: 8, // 8 × 1000 / 20 ms = 400 req/s per instance
  serviceTimeMs: 20,
  costPerInstanceHour: 0.5,
  queueCapacity: 500,
  timeoutMs: 1_000,
};
const db: ComponentSpec = {
  id: "db",
  name: "Database",
  concurrencyPerInstance: 2, // 2 × 1000 / 50 ms = 40 req/s
  serviceTimeMs: 50,
  costPerInstanceHour: 1,
  queueCapacity: 50,
  timeoutMs: 60_000,
};

const single: Topology = {
  nodes: [{ id: "app", spec: app, instances: 1 }],
  edges: [],
};
const chain: Topology = {
  nodes: [
    { id: "app", spec: app, instances: 1 },
    { id: "app2", spec: app, instances: 1 },
    { id: "db", spec: db, instances: 1 },
  ],
  edges: [
    { from: "app", to: "db" },
    { from: "app2", to: "db" },
  ],
};

const load = (to: string, rate: number): Traffic => [
  { to, rates: { read: rate } },
];

function metrics(s: Snapshot, id: string): NodeMetrics {
  const m = s.nodes.find((n) => n.nodeId === id);
  if (m === undefined) throw new Error(`no metrics for ${id}`);
  return m;
}

describe("setNodeInstances", () => {
  it("adding servers drains a backlog built on too few, and the errors stop", () => {
    // 600 req/s against 400 req/s of capacity: the queue fills and overflows.
    const melting = run(createSim(single, { seed: 1 }), 300, load("app", 600));
    const before = melting.snapshots.at(-1)!;
    expect(metrics(before, "app").queueDepth).toBeGreaterThan(400);
    expect(before.totals.errorRate).toBeGreaterThan(100);

    const scaled = setNodeInstances(melting.sim, "app", 2); // 800 req/s
    const after = run(scaled, 600, load("app", 600)).snapshots;
    // The backlog carries over and drains; it does not vanish at once.
    expect(metrics(after[0]!, "app").queueDepth).toBeGreaterThan(300);
    const settled = after.at(-1)!;
    expect(metrics(settled, "app").utilization).toBeCloseTo(0.75, 2);
    expect(metrics(settled, "app").queueDepth).toBeLessThan(10);
    expect(settled.totals.errorRate).toBeLessThan(0.01);
    expect(settled.totals.throughput).toBeCloseTo(600, 0);
    // Two instances bill twice as much as one.
    expect(metrics(settled, "app").costPerHour).toBeCloseTo(
      2 * metrics(before, "app").costPerHour,
      9,
    );
  });

  it("returns a new sim and leaves the old one untouched", () => {
    const sim = createSim(single, { seed: 1 });
    const next = setNodeInstances(sim, "app", 3);
    expect(sim.topology.nodes[0]!.instances).toBe(1);
    expect(next.topology.nodes[0]!.instances).toBe(3);
  });

  it("0 instances takes the node down; it fails what reaches it and costs nothing", () => {
    const sim = setNodeInstances(createSim(single, { seed: 1 }), "app", 0);
    expect(isDown(sim.topology.nodes[0]!)).toBe(true);
    const s = run(sim, 10, load("app", 50)).snapshots.at(-1)!;
    expect(metrics(s, "app").down).toBe(true);
    expect(s.totals.errorRate).toBeCloseTo(50, 9);
    expect(s.totals.throughput).toBe(0);
    expect(metrics(s, "app").costPerHour).toBe(0);
  });

  it("rejects counts that are not whole numbers ≥ 0, and unknown nodes", () => {
    const sim = createSim(single, { seed: 1 });
    expect(() => setNodeInstances(sim, "app", 1.5)).toThrow(TopologyError);
    expect(() => setNodeInstances(sim, "app", -1)).toThrow(TopologyError);
    expect(() => setNodeInstances(sim, "nope", 2)).toThrow(TopologyError);
  });
});

describe("setNodeDropStale", () => {
  it("turned on mid-overload, cuts the stale work the db does and the app's backlog", () => {
    // 80 req/s at the app, but the db behind it does 40: the app's
    // requests time out and their calls go on as abandoned load.
    const overloaded = run(createSim(chain, { seed: 1 }), 600, load("app", 80));
    expect(
      metrics(overloaded.snapshots.at(-1)!, "db").wastedRate,
    ).toBeGreaterThan(1);

    const plain = run(overloaded.sim, 600, load("app", 80)).snapshots.at(-1)!;
    const fixed = setNodeDropStale(overloaded.sim, "app", true);
    const dropping = run(fixed, 600, load("app", 80)).snapshots.at(-1)!;
    expect(metrics(dropping, "db").wastedRate).toBeLessThan(
      metrics(plain, "db").wastedRate,
    );
    // The app now holds at most what can start within its timeout.
    expect(metrics(dropping, "app").queueDepth).toBeLessThan(
      metrics(plain, "app").queueDepth,
    );
  });

  it("changes only that node: another node of the same component keeps its setting", () => {
    const sim = setNodeDropStale(createSim(chain, { seed: 1 }), "app", true);
    const byId = (id: string) => sim.topology.nodes.find((n) => n.id === id)!;
    expect(byId("app").spec.dropStaleRequests).toBe(true);
    expect(byId("app2").spec.dropStaleRequests).toBeUndefined();
    expect(app.dropStaleRequests).toBeUndefined();
    expect(() => setNodeDropStale(sim, "nope", true)).toThrow(TopologyError);
  });
});

describe("setNodeHitRate", () => {
  // Test fixture, not a default: a cache-aside Redis-like node.
  const cache: ComponentSpec = {
    id: "cache",
    name: "Cache",
    concurrencyPerInstance: 50,
    serviceTimeMs: 1,
    costPerInstanceHour: 0.02,
    queueCapacity: 1_000,
    timeoutMs: 1_000,
    hitRate: 0.2,
    aside: true,
    failOpen: true,
  };
  const cached: Topology = {
    nodes: [
      { id: "app", spec: { ...app, concurrencyPerInstance: 40 }, instances: 1 },
      { id: "cache", spec: cache, instances: 1 },
      { id: "db", spec: db, instances: 1 },
    ],
    edges: [
      { from: "app", to: "cache" },
      { from: "cache", to: "db" },
    ],
  };

  it("raised mid-overload, unloads the database and its backlog drains", () => {
    // 60 reads/s, 80% missing: 48 req/s at a database that does 40.
    const missing = run(createSim(cached, { seed: 1 }), 300, load("app", 60));
    const before = missing.snapshots.at(-1)!;
    // It saturates, and the app's threads, held on it, turn requests away.
    expect(metrics(before, "db").utilization).toBeGreaterThan(0.95);
    expect(metrics(before, "db").queueDepth).toBeGreaterThan(20);
    expect(before.totals.errorRate).toBeGreaterThan(1);

    const raised = setNodeHitRate(missing.sim, "cache", 0.9);
    const after = run(raised, 600, load("app", 60)).snapshots;
    // The backlog carries over and drains; it does not vanish at once.
    expect(metrics(after[0]!, "db").queueDepth).toBeGreaterThan(10);
    const settled = after.at(-1)!;
    // 10% of 60 reach the database: 6 of its 40 req/s.
    expect(metrics(settled, "db").arrivalRate).toBeCloseTo(6, 1);
    expect(metrics(settled, "db").utilization).toBeCloseTo(0.15, 2);
    expect(metrics(settled, "cache").completedRate).toBeCloseTo(54, 1);
    expect(settled.totals.errorRate).toBeLessThan(0.01);
    expect(settled.totals.throughput).toBeCloseTo(60, 1);
  });

  it("changes only that node and leaves the old sim untouched", () => {
    const sim = createSim(cached, { seed: 1 });
    const next = setNodeHitRate(sim, "cache", 0.95);
    const byId = (s: typeof sim, id: string) =>
      s.topology.nodes.find((n) => n.id === id)!;
    expect(byId(next, "cache").hitRate).toBe(0.95);
    expect(byId(sim, "cache").hitRate).toBeUndefined();
    expect(cache.hitRate).toBe(0.2);
  });

  it("rejects hit rates outside 0–1, and unknown nodes", () => {
    const sim = createSim(cached, { seed: 1 });
    expect(() => setNodeHitRate(sim, "cache", 1.1)).toThrow(TopologyError);
    expect(() => setNodeHitRate(sim, "cache", -0.1)).toThrow(TopologyError);
    expect(() => setNodeHitRate(sim, "cache", Number.NaN)).toThrow(
      TopologyError,
    );
    expect(() => setNodeHitRate(sim, "nope", 0.5)).toThrow(TopologyError);
  });
});
