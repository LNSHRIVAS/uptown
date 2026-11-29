import { simDefaults } from "@uptown/content";
import { describe, expect, it } from "vitest";
import { createSim, run, step } from "./engine";
import type {
  ComponentSpec,
  NodeInstance,
  Snapshot,
  Topology,
  Traffic,
} from "./types";

// Test fixtures, not defaults: real component numbers live in @uptown/content.
const lb: ComponentSpec = {
  id: "lb",
  name: "Load balancer",
  // 10,000 connections at 1 ms: never queues here, even while it waits on a
  // slow downstream (sync calls hold its threads, CLAUDE.md).
  concurrencyPerInstance: 10_000,
  serviceTimeMs: 1,
  costPerInstanceHour: 0.25,
  queueCapacity: 1_000,
  timeoutMs: 1_000,
};
const app: ComponentSpec = {
  id: "app",
  name: "App server",
  // Threads stay busy while the app waits on the db (sync calls), so 16 of
  // them at 20 ms + the db's response keep it well clear of saturation.
  concurrencyPerInstance: 16,
  serviceTimeMs: 20,
  costPerInstanceHour: 0.5,
  queueCapacity: 50,
  timeoutMs: 1_000,
};
const db: ComponentSpec = {
  ...app,
  id: "db",
  name: "Database",
  concurrencyPerInstance: 2,
  serviceTimeMs: 50, // 2 × 1000 / 50 ms = 40 req/s
};

const node = (
  id: string,
  spec: ComponentSpec,
  instances = 1,
): NodeInstance => ({
  id,
  spec,
  instances,
});

function settled(topology: Topology, traffic: Traffic, ticks = 300): Snapshot {
  return run(createSim(topology, { seed: 1 }), ticks, traffic).snapshots.at(
    -1,
  )!;
}

function nodeMetrics(s: Snapshot, id: string) {
  return s.nodes.find((n) => n.nodeId === id)!;
}

describe("system totals", () => {
  const chain: Topology = {
    nodes: [node("lb", lb), node("app", app), node("db", db)],
    edges: [
      { from: "lb", to: "app" },
      { from: "app", to: "db" },
    ],
  };

  it("end-to-end p50 and p99 are the sums of each node's own p50 and p99 along the path", () => {
    const s = settled(chain, [{ to: "lb", rates: { read: 30 } }]);
    const ids = ["lb", "app", "db"];
    // A node's p50/p99 include the time it waits on sync calls (D); the
    // path counts that time once, at the downstream that spends it.
    const own = (id: string, p: "p50Ms" | "p99Ms") =>
      nodeMetrics(s, id)[p]! - nodeMetrics(s, id).downstreamMs;
    const p50 = ids.reduce((sum, id) => sum + own(id, "p50Ms"), 0);
    const p99 = ids.reduce((sum, id) => sum + own(id, "p99Ms"), 0);
    expect(s.totals.p50Ms).toBeCloseTo(p50, 9);
    expect(s.totals.p99Ms).toBeCloseTo(p99, 9);
    // At 30% / 75% load the path costs at least the sum of service times.
    expect(s.totals.p50Ms).toBeGreaterThan(1 + 20 + 50);
    expect(s.totals.p99Ms!).toBeGreaterThan(s.totals.p50Ms!);
  });

  it("end-to-end latency rises when a node on the path gets busier", () => {
    const light = settled(chain, [{ to: "lb", rates: { read: 10 } }]);
    const busy = settled(chain, [{ to: "lb", rates: { read: 36 } }], 2_000);
    expect(busy.totals.p50Ms!).toBeGreaterThan(light.totals.p50Ms!);
    expect(busy.totals.p99Ms!).toBeGreaterThan(light.totals.p99Ms! + 50);
  });

  it("across paths, p50 is traffic-weighted and p99 is the worst path's", () => {
    // Statics stop at lb (fast); reads go on to db (slow).
    const t: Topology = {
      nodes: [node("lb", lb), node("db", db)],
      edges: [{ from: "lb", to: "db", filter: "read" }],
    };
    const s = settled(t, [{ to: "lb", rates: { read: 20, static: 60 } }]);
    const lbM = nodeMetrics(s, "lb");
    const dbM = nodeMetrics(s, "db");
    const lbOwn50 = lbM.p50Ms! - lbM.downstreamMs;
    const lbOwn99 = lbM.p99Ms! - lbM.downstreamMs;
    const fastPath = lbOwn50;
    const slowPath = lbOwn50 + dbM.p50Ms!;
    expect(s.totals.p50Ms).toBeCloseTo((60 * fastPath + 20 * slowPath) / 80, 6);
    expect(s.totals.p99Ms!).toBeCloseTo(lbOwn99 + dbM.p99Ms!, 6);
  });

  it("reports throughput, error rate and error fraction end to end", () => {
    // 100 req/s into a db that serves 40: once its queue is full, ~60 fail.
    // The lb is as patient as the db, so the failures all happen at the db.
    const t: Topology = {
      nodes: [
        node("lb", { ...lb, timeoutMs: 60_000 }),
        node("db", { ...db, timeoutMs: 60_000 }),
      ],
      edges: [{ from: "lb", to: "db" }],
    };
    const s = settled(t, [{ to: "lb", rates: { write: 100 } }]);
    expect(s.totals.offeredRate).toBe(100);
    expect(s.totals.throughput).toBeGreaterThan(38);
    expect(s.totals.throughput).toBeLessThanOrEqual(40);
    expect(s.totals.errorRate).toBeCloseTo(100 - s.totals.throughput, 6);
    expect(s.totals.errorFraction).toBeCloseTo(s.totals.errorRate / 100, 6);
  });

  it("totals cost per hour and per month over every instance", () => {
    const t: Topology = {
      nodes: [node("lb", lb, 2), node("app", app, 3)],
      edges: [{ from: "lb", to: "app" }],
    };
    const { totals } = step(createSim(t, { seed: 1 }), []).snapshot;
    expect(totals.costPerHour).toBeCloseTo(2 * 0.25 + 3 * 0.5);
    expect(simDefaults.hoursPerMonth.value).toBe(730);
    expect(totals.costPerMonth).toBeCloseTo(totals.costPerHour * 730);
  });

  it("with no traffic, nothing completes: zero throughput and errors, no latency", () => {
    const { totals } = step(createSim(chain, { seed: 1 }), []).snapshot;
    expect(totals.throughput).toBe(0);
    expect(totals.errorRate).toBe(0);
    expect(totals.errorFraction).toBe(0);
    expect(totals.p50Ms).toBeNull();
    expect(totals.p99Ms).toBeNull();
  });
});
