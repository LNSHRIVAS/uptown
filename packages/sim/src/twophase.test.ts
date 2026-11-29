// Two-phase sync callers (CLAUDE.md, Synchronous calls): a caller forwards a
// request as soon as its own work is done, so the request waits in the
// downstream's queue, while the caller's thread stays held for the call.
// The held threads are inCall: thread occupancy, not a copy of the request.

import { describe, expect, it } from "vitest";
import { createSim, run } from "./engine";
import type {
  ComponentSpec,
  NodeInstance,
  NodeMetrics,
  Sim,
  Snapshot,
  Topology,
  Traffic,
} from "./types";

// Test fixtures, not defaults: real component numbers live in @uptown/content.
const app: ComponentSpec = {
  id: "app",
  name: "App server",
  concurrencyPerInstance: 4,
  serviceTimeMs: 20,
  costPerInstanceHour: 0.5,
  queueCapacity: 50,
  timeoutMs: 1_000,
};
// A downstream with so many threads it never queues: its response is just S.
const roomy = (serviceTimeMs: number): ComponentSpec => ({
  id: `roomy-${serviceTimeMs}`,
  name: "Roomy downstream",
  concurrencyPerInstance: 1_000,
  serviceTimeMs,
  costPerInstanceHour: 1,
  queueCapacity: 1_000,
  timeoutMs: 60_000,
});

const node = (
  id: string,
  spec: ComponentSpec,
  instances = 1,
): NodeInstance => ({
  id,
  spec,
  instances,
});

function metrics(s: Snapshot, id: string): NodeMetrics {
  const m = s.nodes.find((n) => n.nodeId === id);
  if (m === undefined) throw new Error(`no metrics for ${id}`);
  return m;
}

const runFor = (
  topology: Topology,
  ticks: number,
  traffic: Traffic | ((t: number) => Traffic),
) => run(createSim(topology, { seed: 1 }), ticks, traffic);

const held = (sim: Sim, id: string): number => {
  const live = sim.queues[id]!;
  const gone = sim.abandoned[id]!;
  return (
    live.read + live.write + live.static + gone.read + gone.write + gone.static
  );
};

describe("two-phase sync callers", () => {
  // 50 threads × 1000 / (20 + 1000) ms ≈ 49 req/s: 10 req/s is light load,
  // but every request spends a whole second in the downstream.
  // The app waits up to 5 s, so the 1 s call never times it out.
  const wide: ComponentSpec = {
    ...app,
    concurrencyPerInstance: 50,
    timeoutMs: 5_000,
  };
  const slowCall: Topology = {
    nodes: [node("app", wide), node("slow", roomy(1_000))],
    edges: [{ from: "app", to: "slow" }],
  };
  const traffic: Traffic = [{ to: "app", rates: { read: 10 } }];

  it("forwards a request once its own work is done, so the downstream sees it at once", () => {
    const { snapshots } = runFor(slowCall, 3, traffic);
    // After 0.2 s the app has done 20 ms of work per request and handed
    // nearly all of them on. Waiting out the 1 s call first would forward
    // almost none yet.
    expect(metrics(snapshots[1]!, "slow").arrivalRate).toBeGreaterThan(9);
  });

  it("counts each request in one place: the caller holds only its own work, the call is inCall", () => {
    const { sim, snapshots } = runFor(slowCall, 300, traffic);
    const a = metrics(snapshots.at(-1)!, "app");
    // Little's law at each node: the app holds λ × 20 ms of its own work,
    // the downstream λ × 1 s.
    expect(held(sim, "app")).toBeCloseTo(10 * 0.02, 2);
    expect(held(sim, "slow")).toBeCloseTo(10 * 1, 2);
    // The thread stays held for the call: 10 req/s × 1 s = 10 threads.
    expect(a.inCall).toBeCloseTo(10, 3);
    // Thread occupancy is own work plus calls, (0.2 + 10) / 50.
    expect(a.utilization).toBeCloseTo((0.2 + 10) / 50, 3);
    // In total the system holds λ × end-to-end time, counted once.
    expect(held(sim, "app") + held(sim, "slow")).toBeCloseTo(10 * 1.02, 2);
  });

  it("inCall follows Little's law over the calls made: forwarded rate × the downstream's response", () => {
    const ramp = (t: number): Traffic => [
      { to: "app", rates: { read: Math.min(40, 2 + 4 * t) } },
    ];
    const t: Topology = {
      nodes: [
        node("app", wide),
        node("db", { ...roomy(50), concurrencyPerInstance: 3 }),
      ],
      edges: [{ from: "app", to: "db" }],
    };
    const { snapshots } = runFor(t, 200, ramp);
    for (let i = 1; i < snapshots.length; i++) {
      const a = metrics(snapshots[i]!, "app");
      const dbBefore = metrics(snapshots[i - 1]!, "db");
      // R from the previous tick (the one-tick lag), every request calls.
      expect(a.downstreamMs).toBeCloseTo(dbBefore.responseMs, 9);
      expect(a.inCall).toBeCloseTo(
        ((a.servedRate + a.errorRate) * a.downstreamMs) / 1000,
        6,
      );
      expect(a.inCall).toBeLessThanOrEqual(wide.concurrencyPerInstance);
    }
  });

  it("at saturation own work and calls share the threads: λ = c × 1000 / (S + D)", () => {
    const patient: ComponentSpec = { ...app, timeoutMs: 600_000 };
    const t: Topology = {
      nodes: [node("app", patient), node("db", roomy(30))],
      edges: [{ from: "app", to: "db" }],
    };
    const { sim, snapshots } = runFor(t, 600, [
      { to: "app", rates: { read: 500 } },
    ]);
    const a = metrics(snapshots.at(-1)!, "app");
    const capacity = (4 * 1000) / (20 + 30); // 80 req/s
    // Its queue is full, so the threads run at the ρe where Lq = 50 (≈ 98%).
    expect(a.queueDepth).toBeCloseTo(patient.queueCapacity, 3);
    expect(a.servedRate).toBeGreaterThan(0.97 * capacity);
    expect(a.servedRate).toBeLessThanOrEqual(capacity);
    // The busy threads split into own work (80 × 20 ms) and calls
    // (80 × 30 ms), in proportion S : D, and together they are ρe × c.
    const ownBusy = (a.servedRate * patient.serviceTimeMs) / 1000;
    expect(a.inCall).toBeCloseTo((a.servedRate * 30) / 1000, 6);
    expect(ownBusy + a.inCall).toBeCloseTo((4 * a.servedRate) / capacity, 6);
    // The free threads, c − inCall, run the own queue with service time S,
    // and are nearly all busy: the backlog waits here for one to free up.
    expect(ownBusy / (4 - a.inCall)).toBeGreaterThan(0.95);
    // Only the requests actually in a call are at the downstream.
    expect(held(sim, "db")).toBeLessThan(3);
  });

  it("a down caller's held work is lost, but what it already forwarded still finishes downstream", () => {
    const t: Topology = {
      nodes: [node("app", wide), node("slow", roomy(1_000))],
      edges: [{ from: "app", to: "slow" }],
    };
    const before = runFor(t, 300, traffic);
    const down = run(
      {
        ...before.sim,
        topology: {
          ...before.sim.topology,
          nodes: before.sim.topology.nodes.map((n) =>
            n.id === "app" ? { ...n, down: true } : n,
          ),
        },
      },
      20,
      traffic,
    );
    const first = down.snapshots[0]!;
    // The app loses its ~0.2 requests of own work and fails new arrivals.
    expect(metrics(first, "app").errorRate).toBeCloseTo(10 + 0.2 / 0.1, 1);
    expect(metrics(first, "app").inCall).toBe(0);
    // The ~10 in the downstream keep completing, draining over its 1 s
    // service time: 10 / (1 + 0.1) per second in the first tick.
    expect(first.totals.throughput).toBeCloseTo(10 / 1.1, 3);
    expect(down.snapshots[9]!.totals.throughput).toBeGreaterThan(3);
  });
});
