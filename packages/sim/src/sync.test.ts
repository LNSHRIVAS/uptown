// Synchronous calls: a caller's thread stays busy while its downstream calls
// run, so a slow downstream ties up upstream capacity (CLAUDE.md, Synchronous
// calls).

import { describe, expect, it } from "vitest";
import { createSim, run } from "./engine";
import type {
  ComponentSpec,
  Edge,
  NodeInstance,
  NodeMetrics,
  Snapshot,
  Topology,
  Traffic,
} from "./types";

// Test fixtures, not defaults: real component numbers live in @uptown/content.
const app: ComponentSpec = {
  id: "app",
  name: "App server",
  concurrencyPerInstance: 4, // 4 × 1000 / 20 ms = 200 req/s with no downstream
  serviceTimeMs: 20,
  costPerInstanceHour: 0.5,
  queueCapacity: 50,
  timeoutMs: 1_000,
};
const db: ComponentSpec = {
  id: "db",
  name: "Database",
  concurrencyPerInstance: 2, // 2 × 1000 / 50 ms = 40 req/s
  serviceTimeMs: 50,
  costPerInstanceHour: 1,
  queueCapacity: 50,
  timeoutMs: 1_000,
};
const cache: ComponentSpec = {
  id: "cache",
  name: "Cache",
  concurrencyPerInstance: 100, // 100 × 1000 / 0.1 ms = 1,000,000 req/s
  serviceTimeMs: 0.1,
  costPerInstanceHour: 0.1,
  queueCapacity: 1_000,
  timeoutMs: 1_000,
};
// A downstream with so many threads it never queues: its response is just S.
const roomy = (serviceTimeMs: number): ComponentSpec => ({
  ...db,
  id: `roomy-${serviceTimeMs}`,
  concurrencyPerInstance: 1_000,
  serviceTimeMs,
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

function runFor(
  topology: Topology,
  ticks: number,
  traffic: Traffic | ((t: number) => Traffic),
) {
  return run(createSim(topology, { seed: 1 }), ticks, traffic);
}

function settled(topology: Topology, traffic: Traffic, ticks = 300): Snapshot {
  return runFor(topology, ticks, traffic).snapshots.at(-1)!;
}

// The same app with twice the threads, so a healthy db leaves it plenty of room.
const wideApp: ComponentSpec = {
  ...app,
  id: "wide",
  concurrencyPerInstance: 8,
};

const appCalls = (
  spec: ComponentSpec,
  mode?: Edge["mode"],
  caller: ComponentSpec = app,
): Topology => ({
  nodes: [node("app", caller), node("db", spec)],
  edges: [{ from: "app", to: "db", ...(mode ? { mode } : {}) }],
});

describe("synchronous calls", () => {
  it("edges are sync by default: the caller's effective service time includes the call", () => {
    const s = settled(appCalls(roomy(30)), [
      { to: "app", rates: { read: 50 } },
    ]);
    const a = metrics(s, "app");
    expect(a.downstreamMs).toBeCloseTo(30, 6);
    expect(a.effectiveServiceMs).toBeCloseTo(20 + 30, 6);
    // 4 threads × 1000 / 50 ms = 80 req/s.
    expect(a.utilization).toBeCloseTo(50 / 80, 6);
    expect(a.p50Ms).toBeGreaterThanOrEqual(50);
  });

  it("with a fast downstream, the upstream behaves like today", () => {
    const traffic: Traffic = [{ to: "app", rates: { read: 150 } }];
    const alone = metrics(
      settled({ nodes: [node("app", app)], edges: [] }, traffic),
      "app",
    );
    const calling = metrics(settled(appCalls(cache), traffic), "app");
    expect(calling.effectiveServiceMs).toBeLessThan(20.2);
    expect(calling.utilization).toBeCloseTo(alone.utilization, 2);
    expect(calling.servedRate).toBeCloseTo(alone.servedRate, 6);
    expect(calling.errorRate).toBeCloseTo(alone.errorRate, 6);
    expect(calling.p50Ms! / alone.p50Ms!).toBeCloseTo(1, 1);
    expect(calling.p99Ms! / alone.p99Ms!).toBeCloseTo(1, 1);
  });

  it("doubling a downstream's latency lowers the upstream's capacity measurably", () => {
    // Offer far more than the app can serve, with a queue that never times
    // out, so its served rate is its capacity: c × 1000 / (S + D).
    const patientApp: ComponentSpec = { ...app, timeoutMs: 600_000 };
    const capacity = (dbMs: number) => {
      const t: Topology = {
        nodes: [node("app", patientApp), node("db", roomy(dbMs))],
        edges: [{ from: "app", to: "db" }],
      };
      return metrics(
        settled(t, [{ to: "app", rates: { read: 500 } }], 600),
        "app",
      ).servedRate;
    };
    const fast = capacity(20); // 4000 / 40 ms = 100 req/s
    const slow = capacity(40); // 4000 / 60 ms ≈ 66.7 req/s
    expect(fast).toBeGreaterThan(95);
    expect(fast).toBeLessThanOrEqual(100);
    expect(slow).toBeGreaterThan(64);
    expect(slow).toBeLessThanOrEqual(4000 / 60);
    expect(slow / fast).toBeLessThan(0.7);
  });

  it("overloading only the downstream eventually saturates the upstream (the cascade)", () => {
    // The app gets 30 req/s, well within its means (ρ ≈ 0.5 while the db
    // answers in ~120 ms). After 10 s a batch job starts hitting the db
    // directly at 60 req/s, 150% of its 40 req/s. Nothing about the app's
    // own load changes.
    const t = appCalls(db, undefined, wideApp);
    const traffic = (time: number): Traffic => [
      { to: "app", rates: { read: 30 } },
      ...(time >= 10 ? [{ to: "db", rates: { write: 60 } }] : []),
    ];
    const { snapshots } = runFor(t, 400, traffic);
    const before = snapshots[99]!;
    const after = snapshots.at(-1)!;

    const appBefore = metrics(before, "app");
    expect(appBefore.utilization).toBeLessThan(0.7);
    expect(appBefore.queueDepth).toBeLessThan(1);
    expect(appBefore.errorRate).toBeLessThan(1e-6);

    const dbAfter = metrics(after, "db");
    expect(dbAfter.queueDepth).toBeCloseTo(db.queueCapacity, 3);

    const appAfter = metrics(after, "app");
    expect(appAfter.downstreamMs).toBeGreaterThan(3 * appBefore.downstreamMs);
    expect(appAfter.utilization).toBeGreaterThan(1);
    expect(appAfter.queueDepth).toBeGreaterThan(app.queueCapacity * 0.9);
    expect(appAfter.errorRate).toBeGreaterThan(20);
    expect(appAfter.servedRate).toBeLessThan(10);
  });

  it("reports the caller's calls that failed downstream, without counting them twice in the totals", () => {
    // The db alone is overloaded, with a timeout so long the app never gives
    // up first: failures happen at the db, where its queue overflows.
    const patientApp: ComponentSpec = { ...app, timeoutMs: 600_000 };
    const t: Topology = {
      nodes: [
        node("app", patientApp, 2),
        node("db", { ...db, timeoutMs: 600_000 }),
      ],
      edges: [{ from: "app", to: "db" }],
    };
    const s = settled(
      t,
      [
        { to: "app", rates: { read: 60 } },
        { to: "db", rates: { write: 60 } },
      ],
      2_000,
    );
    const a = metrics(s, "app");
    const d = metrics(s, "db");
    expect(d.errorRate).toBeGreaterThan(0);
    // The db fails the same share of each caller's requests.
    const dbFailShare = d.errorRate / (d.errorRate + d.servedRate);
    expect(a.downstreamErrorRate).toBeCloseTo(a.servedRate * dbFailShare, 6);
    // Each failure counts once, at the node where it happened.
    expect(s.totals.errorRate).toBeCloseTo(a.errorRate + d.errorRate, 6);
  });

  it("a caller's request fails when its wait plus the downstream time passes its timeout", () => {
    // Same effective service time (620 ms) and so the same queue, but the
    // caller spends 600 ms of its 1 s budget inside the call: it times out
    // in the queue far more often than a standalone node with S = 620 ms.
    const patientDb = roomy(600);
    const caller: ComponentSpec = { ...app, concurrencyPerInstance: 2 };
    const calling: Topology = {
      nodes: [node("app", caller), node("db", patientDb)],
      edges: [{ from: "app", to: "db" }],
    };
    const standalone: Topology = {
      nodes: [node("app", { ...caller, serviceTimeMs: 620 })],
      edges: [],
    };
    const traffic: Traffic = [{ to: "app", rates: { read: 2 } }];
    const c = metrics(settled(calling, traffic, 2_000), "app");
    const s = metrics(settled(standalone, traffic, 2_000), "app");
    expect(c.effectiveServiceMs).toBeCloseTo(620, 6);
    expect(c.utilization).toBeCloseTo(s.utilization, 6);
    const failShare = (m: NodeMetrics) => m.errorRate / m.arrivalRate;
    expect(failShare(s)).toBeGreaterThan(0.01);
    expect(failShare(c)).toBeGreaterThan(2 * failShare(s));
    // Successful requests waited at most T − D, so they take at most T plus
    // the node's own S (which the timeout does not cover, as before).
    expect(c.p99Ms).toBeLessThanOrEqual(
      caller.timeoutMs + caller.serviceTimeMs + 1e-9,
    );
  });

  it("a downstream slower than the caller's timeout fails every request at the caller", () => {
    const t: Topology = {
      nodes: [
        node("app", { ...app, concurrencyPerInstance: 50 }),
        node("db", roomy(1_500)),
      ],
      edges: [{ from: "app", to: "db" }],
    };
    const a = metrics(settled(t, [{ to: "app", rates: { read: 10 } }]), "app");
    // The caller gives up at its timeout, which frees the thread.
    expect(a.downstreamMs).toBe(app.timeoutMs);
    expect(a.servedRate).toBeLessThan(1e-6);
    expect(a.errorRate).toBeCloseTo(10, 6);
  });

  it("weights the downstream time by the share of requests calling each edge", () => {
    // Writes call the slow db, reads the fast cache, 3:1.
    const t: Topology = {
      nodes: [
        node("app", { ...app, concurrencyPerInstance: 50 }),
        node("db", roomy(100)),
        node("cache", roomy(4)),
      ],
      edges: [
        { from: "app", to: "db", filter: "write" },
        { from: "app", to: "cache", filter: "read" },
      ],
    };
    const a = metrics(
      settled(t, [{ to: "app", rates: { read: 30, write: 10 } }]),
      "app",
    );
    expect(a.downstreamMs).toBeCloseTo(0.75 * 4 + 0.25 * 100, 6);
  });

  it("an async edge does not hold the caller's thread, and its failures are not the caller's", () => {
    const t = appCalls(db, "async");
    const traffic: Traffic = [
      { to: "app", rates: { read: 30 } },
      { to: "db", rates: { write: 60 } },
    ];
    const s = settled(t, traffic, 400);
    const a = metrics(s, "app");
    expect(metrics(s, "db").errorRate).toBeGreaterThan(0);
    expect(a.downstreamMs).toBe(0);
    expect(a.effectiveServiceMs).toBe(app.serviceTimeMs);
    expect(a.utilization).toBeCloseTo(30 / 200, 6);
    expect(a.downstreamErrorRate).toBe(0);
  });

  it("converges to a steady state despite the one-tick lag", () => {
    const lb: ComponentSpec = {
      ...cache,
      id: "lb",
      serviceTimeMs: 1,
      concurrencyPerInstance: 50,
    };
    const t: Topology = {
      nodes: [node("lb", lb), node("app", app, 2), node("db", db, 2)],
      edges: [
        { from: "lb", to: "app" },
        { from: "app", to: "db" },
      ],
    };
    // Busy everywhere: db at 75%, app around 70%.
    const { snapshots } = runFor(t, 1_000, [{ to: "lb", rates: { read: 60 } }]);
    const tail = snapshots.slice(-100);
    for (const id of ["lb", "app", "db"]) {
      for (const key of [
        "utilization",
        "queueDepth",
        "p50Ms",
        "p99Ms",
        "downstreamMs",
        "servedRate",
      ] as const) {
        const values = tail.map((s) => metrics(s, id)[key] ?? Number.NaN);
        const spread = Math.max(...values) - Math.min(...values);
        expect(spread, `${id}.${key}`).toBeLessThan(
          1e-6 * Math.max(1, Math.abs(values[0]!)),
        );
      }
    }
    const last = snapshots.at(-1)!;
    // In the steady state each caller's D equals its downstream's response.
    expect(metrics(last, "app").downstreamMs).toBeCloseTo(
      metrics(last, "db").responseMs,
      6,
    );
    expect(metrics(last, "lb").downstreamMs).toBeCloseTo(
      metrics(last, "app").responseMs,
      6,
    );
    expect(metrics(last, "db").utilization).toBeGreaterThan(0.7);
  });

  it("conserves requests end to end: offered = completed + failed + still in the system", () => {
    const t = appCalls(db, undefined, wideApp);
    const traffic = (time: number): Traffic => [
      { to: "app", rates: { read: 30, write: 5 } },
      ...(time >= 5 && time < 25 ? [{ to: "db", rates: { write: 70 } }] : []),
    ];
    const { sim, snapshots } = runFor(t, 400, traffic);
    const dt = 1 / sim.config.ticksPerSecond;
    let offered = 0;
    let completed = 0;
    let failed = 0;
    for (const s of snapshots) {
      offered += s.totals.offeredRate * dt;
      completed += s.totals.throughput * dt;
      failed += s.totals.errorRate * dt;
    }
    const inSystem = Object.values(sim.queues).reduce(
      (sum, mix) => sum + mix.read + mix.write + mix.static,
      0,
    );
    expect(failed).toBeGreaterThan(100);
    expect(completed + failed + inSystem).toBeCloseTo(offered, 6);
  });
});

describe("abandoned calls", () => {
  // The app gives up after 500 ms. Near its capacity its own queue wait
  // varies, so some requests wait long enough that their db call (~180 ms)
  // pushes them past the timeout mid-call: the app has already counted
  // them as errors, but the db still does the work.
  const impatientApp: ComponentSpec = {
    ...wideApp,
    id: "impatient",
    timeoutMs: 500,
  };
  const patientDb: ComponentSpec = {
    ...db,
    id: "patient-db",
    timeoutMs: 60_000,
  };
  const t = appCalls(patientDb, undefined, impatientApp);
  const at = (rate: number) =>
    runFor(t, 600, [{ to: "app", rates: { read: rate } }]);

  it("a db slow enough that callers time out mid-call stays busy while goodput falls", () => {
    const calm = at(33).snapshots.at(-1)!;
    const busy = at(36).snapshots.at(-1)!;
    const calmDb = metrics(calm, "db");
    const busyDb = metrics(busy, "db");

    // Calm: everything the app takes in completes; nothing is wasted.
    expect(calm.totals.throughput).toBeCloseTo(33, 2);
    expect(calmDb.wastedRate).toBeLessThan(0.01);

    // Busy: a share of the db's work is for requests the app gave up on.
    expect(busyDb.wastedRate).toBeGreaterThan(0.05 * busyDb.arrivalRate);
    expect(busyDb.utilization).toBeGreaterThanOrEqual(calmDb.utilization);
    // More offered, less delivered: the db's servers spend time on waste.
    expect(busy.totals.throughput).toBeLessThan(calm.totals.throughput - 2);
    expect(busyDb.servedRate + busyDb.wastedRate).toBeGreaterThan(
      busy.totals.throughput + 3,
    );
    // Abandoned work is never throughput, and its failures are counted once,
    // by the app, when it gave up.
    expect(busy.totals.throughput).toBeCloseTo(busyDb.servedRate, 6);
    expect(busyDb.errorRate).toBeLessThan(1e-6);
    expect(busy.totals.errorRate).toBeCloseTo(
      metrics(busy, "app").errorRate,
      6,
    );
  });

  it("requests are still conserved with abandoned load in flight", () => {
    const { sim, snapshots } = at(36);
    const dt = 1 / sim.config.ticksPerSecond;
    let offered = 0;
    let settledCount = 0;
    for (const s of snapshots) {
      offered += s.totals.offeredRate * dt;
      settledCount += (s.totals.throughput + s.totals.errorRate) * dt;
    }
    const live = Object.values(sim.queues).reduce(
      (sum, mix) => sum + mix.read + mix.write + mix.static,
      0,
    );
    const abandoned = Object.values(sim.abandoned).reduce(
      (sum, mix) => sum + mix.read + mix.write + mix.static,
      0,
    );
    expect(abandoned).toBeGreaterThan(0);
    // Abandoned requests in queues were already counted as errors.
    expect(settledCount + live).toBeCloseTo(offered, 6);
  });
});
