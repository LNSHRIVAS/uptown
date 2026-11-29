// Async edges, jobs and the message queue (broker): the caller never waits on
// work it hands off, a slow consumer grows the backlog instead of slowing the
// producer, and the backlog drains once the consumer catches up (CLAUDE.md,
// "Async edges and jobs", "Message queue").

import { componentDefaults } from "@uptown/content";
import { describe, expect, it } from "vitest";
import {
  addArrivals,
  backlogCount,
  expireBefore,
  oldestAgeMs,
  pullRate,
  takeOldest,
} from "./broker";
import { componentSpecFromContent } from "./content";
import { createSim, run, setNodeDown, step } from "./engine";
import { serveQueue } from "./queue";
import type {
  ComponentSpec,
  NodeInstance,
  NodeMetrics,
  Sim,
  Snapshot,
  Topology,
  Traffic,
} from "./types";

const queue = componentSpecFromContent(componentDefaults.queue);

// Test fixtures, not defaults: real component numbers live in @uptown/content.
const app: ComponentSpec = {
  id: "app",
  name: "App server",
  concurrencyPerInstance: 4, // 4 × 1000 / 20 ms = 200 req/s
  serviceTimeMs: 20,
  costPerInstanceHour: 0.5,
  queueCapacity: 50,
  timeoutMs: 1_000,
};
// A worker doing 500 ms jobs on 2 threads: 4 jobs/s.
const worker: ComponentSpec = {
  id: "worker",
  name: "Worker",
  concurrencyPerInstance: 2,
  serviceTimeMs: 500,
  costPerInstanceHour: 0.5,
  queueCapacity: 500,
  timeoutMs: 30_000,
};
const workerRate = (instances = 1) =>
  (instances * worker.concurrencyPerInstance * 1_000) / worker.serviceTimeMs;

const node = (
  id: string,
  spec: ComponentSpec,
  instances = 1,
): NodeInstance => ({ id, spec, instances });

function metrics(s: Snapshot, id: string): NodeMetrics {
  const m = s.nodes.find((n) => n.nodeId === id);
  if (m === undefined) throw new Error(`no metrics for ${id}`);
  return m;
}

const TPS = 10;
const ticks = (seconds: number) => seconds * TPS;

function runFor(
  topology: Topology,
  seconds: number,
  traffic: Traffic | ((t: number) => Traffic),
  sim: Sim = createSim(topology, { seed: 1 }),
) {
  return run(sim, ticks(seconds), traffic);
}

/** app → worker along an async edge, without a queue. */
const asyncTo = (spec: ComponentSpec, instances = 1): Topology => ({
  nodes: [node("app", app), node("worker", spec, instances)],
  edges: [{ from: "app", to: "worker", mode: "async" }],
});

/** app → queue (async) → worker. */
const viaQueue = (instances = 1, appToQueue: "sync" | "async" = "async") => ({
  nodes: [
    node("app", app),
    node("queue", queue),
    node("worker", worker, instances),
  ],
  edges: [
    { from: "app", to: "queue", mode: appToQueue },
    { from: "queue", to: "worker" },
  ],
});

const jobs = (rate: number): Traffic => [{ to: "app", rates: { write: rate } }];

describe("async edges", () => {
  it("never add to the caller's latency, however slow the downstream", () => {
    const fast = { ...worker, serviceTimeMs: 1 };
    const slow = { ...worker, serviceTimeMs: 5_000 };
    const at = (spec: ComponentSpec) =>
      runFor(asyncTo(spec), 30, jobs(20)).snapshots.at(-1)!;
    const a = at(fast);
    const b = at(slow);
    for (const s of [a, b]) {
      const caller = metrics(s, "app");
      expect(caller.downstreamMs).toBe(0);
      expect(caller.effectiveServiceMs).toBe(app.serviceTimeMs);
      expect(caller.inCall).toBe(0);
    }
    expect(metrics(b, "app").p99Ms).toBe(metrics(a, "app").p99Ms);
    // The user's request ends at the caller: end-to-end latency is its own.
    expect(b.totals.p50Ms!).toBeCloseTo(metrics(b, "app").p50Ms!, 9);
    expect(b.totals.p99Ms).toBe(a.totals.p99Ms);
    // The slow worker drowns, but that is the jobs' problem.
    expect(metrics(b, "worker").errorRate).toBeGreaterThan(0);
    expect(b.totals.errorRate).toBe(0);
    expect(b.totals.jobs.errorRate).toBeGreaterThan(0);
  });

  it("answer the request at the caller and hand its work on as a job", () => {
    const s = runFor(asyncTo(worker, 10), 30, jobs(10)).snapshots.at(-1)!;
    expect(s.totals.throughput).toBeCloseTo(10, 6);
    expect(metrics(s, "app").enqueuedRate).toBeCloseTo(10, 6);
    expect(metrics(s, "app").completedRate).toBeCloseTo(10, 6);
    expect(s.totals.jobs.enqueuedRate).toBeCloseTo(10, 6);
    expect(s.totals.jobs.completedRate).toBeCloseTo(10, 4);
    expect(metrics(s, "worker").jobCompletedRate).toBeCloseTo(10, 4);
  });

  it("keep requests and jobs each conserved", () => {
    const topology = viaQueue(1);
    const load = (t: number) => jobs(t < 20 ? 12 : 1);
    let sim = createSim(topology, { seed: 1 });
    const total = (
      m: Readonly<
        Record<string, { read: number; write: number; static: number }>
      >,
    ) =>
      Object.values(m).reduce((sum, x) => sum + x.read + x.write + x.static, 0);
    let offered = 0;
    let answered = 0;
    let failed = 0;
    let enqueued = 0;
    let finished = 0;
    let lost = 0;
    for (let i = 0; i < ticks(60); i++) {
      const r = step(sim, load(sim.tick / TPS));
      const dt = 1 / TPS;
      offered += r.snapshot.totals.offeredRate * dt;
      answered += r.snapshot.totals.throughput * dt;
      failed += r.snapshot.totals.errorRate * dt;
      enqueued += r.snapshot.totals.jobs.enqueuedRate * dt;
      finished += r.snapshot.totals.jobs.completedRate * dt;
      lost += r.snapshot.totals.jobs.errorRate * dt;
      sim = r.sim;
    }
    expect(offered).toBeCloseTo(answered + failed + total(sim.queues), 6);
    expect(enqueued).toBeCloseTo(finished + lost + total(sim.jobs), 6);
    expect(total(sim.jobs)).toBeGreaterThan(0); // still draining
  });
});

describe("message queue", () => {
  it("is a broker that keeps messages for SQS's 4-day retention", () => {
    expect(queue.broker).toBe(true);
    expect(queue.timeoutMs).toBe(4 * 24 * 3_600 * 1_000);
    expect(queue.deliveryBatch).toBe(10);
  });

  it("grows its backlog at λ − μ while the workers are slower than arrivals", () => {
    const arrivals = 10;
    const { snapshots } = runFor(viaQueue(1), 60, jobs(arrivals));
    const backlog = (t: number) =>
      metrics(snapshots[ticks(t) - 1]!, "queue").queueDepth;
    const growth = (backlog(60) - backlog(30)) / 30;
    expect(growth).toBeCloseTo(arrivals - workerRate(), 0);
    expect(backlog(60)).toBeGreaterThan(backlog(30));
  });

  it("drains its backlog after the burst, at μ − λ", () => {
    const burst = (t: number) => jobs(t < 30 ? 10 : 1);
    const { snapshots } = runFor(viaQueue(1), 200, burst);
    const backlog = (t: number) =>
      metrics(snapshots[ticks(t) - 1]!, "queue").queueDepth;
    const peak = Math.max(
      ...snapshots.map((s) => metrics(s, "queue").queueDepth),
    );
    expect(peak).toBeGreaterThan(100);
    const drain = (backlog(60) - backlog(90)) / 30;
    expect(drain).toBeCloseTo(workerRate() - 1, 0);
    expect(backlog(200)).toBeLessThan(1);
    expect(snapshots.at(-1)!.totals.jobs.errorRate).toBeLessThan(1e-9);
  });

  it("decouples: a slow worker grows the backlog but does not slow the caller", () => {
    const at = (instances: number) =>
      runFor(viaQueue(instances), 60, jobs(10)).snapshots.at(-1)!;
    const slow = at(1);
    const fast = at(10);
    expect(metrics(slow, "queue").queueDepth).toBeGreaterThan(100);
    expect(metrics(fast, "queue").queueDepth).toBeLessThan(5);
    for (const key of [
      "p50Ms",
      "p99Ms",
      "utilization",
      "downstreamMs",
    ] as const) {
      expect(metrics(slow, "app")[key]).toBe(metrics(fast, "app")[key]);
    }
    expect(slow.totals.p99Ms).toBe(fast.totals.p99Ms);
    expect(slow.totals.errorRate).toBe(0);
  });

  it("with a sync edge, the caller waits for the enqueue only, never for the workers", () => {
    const s = runFor(viaQueue(1, "sync"), 60, jobs(10)).snapshots.at(-1)!;
    expect(metrics(s, "queue").queueDepth).toBeGreaterThan(100);
    expect(metrics(s, "app").downstreamMs).toBeCloseTo(queue.serviceTimeMs, 6);
    expect(s.totals.throughput).toBeCloseTo(10, 6);
    expect(metrics(s, "queue").completedRate).toBeCloseTo(10, 6);
  });

  it("keeps its consumers busy without queueing past servers × batch", () => {
    const s = runFor(viaQueue(1), 60, jobs(10)).snapshots.at(-1)!;
    const w = metrics(s, "worker");
    const servers = worker.concurrencyPerInstance;
    expect(w.utilization).toBeGreaterThan(0.9);
    expect(w.utilization).toBeLessThan(1);
    expect(w.queueDepth).toBeLessThanOrEqual(
      servers * (queue.deliveryBatch ?? 1),
    );
    // Nothing dropped or timed out: its waiting room is only servers ×
    // batch, so the wait there is nearly FIFO, far below its timeout.
    expect(w.errorRate).toBeLessThan(1e-9);
    expect(w.p99Ms).toBeLessThan(worker.timeoutMs / 2);
    expect(w.servedRate).toBeCloseTo(workerRate() * w.utilization, 1);
  });

  it("reports the age of its oldest message", () => {
    const quiet = (t: number) => jobs(t < 10 ? 10 : 0);
    const topology = viaQueue(1);
    // No consumer at all for the first 30 s: every message waits.
    const down = setNodeDown(createSim(topology, { seed: 1 }), "worker", true);
    const { snapshots, sim } = runFor(topology, 30, quiet, down);
    const age = metrics(snapshots.at(-1)!, "queue").oldestMessageAgeMs;
    expect(age).toBeCloseTo(30_000, -2);
    expect(snapshots.at(-1)!.totals.jobs.oldestMessageAgeMs).toBe(age);
    expect(metrics(snapshots.at(-1)!, "queue").queueDepth).toBeCloseTo(100, 6);
    // The worker comes back: the backlog drains and the age falls to 0.
    const after = runFor(
      topology,
      60,
      quiet,
      setNodeDown(sim, "worker", false),
    );
    const ages = after.snapshots.map(
      (s) => metrics(s, "queue").oldestMessageAgeMs,
    );
    expect(Math.max(...ages)).toBeGreaterThan(30_000);
    expect(ages.at(-1)).toBe(0);
  });

  it("holds the backlog while its workers are down and fails nothing", () => {
    const topology = viaQueue(1);
    const down = setNodeDown(createSim(topology, { seed: 1 }), "worker", true);
    const s = runFor(topology, 20, jobs(5), down).snapshots.at(-1)!;
    // All 100 sent but the app's last tick of work in progress.
    expect(metrics(s, "queue").queueDepth).toBeCloseTo(100, 0);
    expect(s.totals.jobs.errorRate).toBe(0);
    expect(s.totals.errorRate).toBe(0);
  });

  it("deletes messages older than the retention period, as job errors", () => {
    const shortLived: ComponentSpec = { ...queue, timeoutMs: 5_000 };
    const topology: Topology = {
      nodes: [
        node("app", app),
        node("queue", shortLived),
        node("worker", worker),
      ],
      edges: [
        { from: "app", to: "queue", mode: "async" },
        { from: "queue", to: "worker" },
      ],
    };
    const down = setNodeDown(createSim(topology, { seed: 1 }), "worker", true);
    const s = runFor(topology, 30, jobs(10), down).snapshots.at(-1)!;
    // In the steady state, what arrives 5 s ago expires now.
    expect(metrics(s, "queue").queueDepth).toBeCloseTo(50, 0);
    expect(s.totals.jobs.errorRate).toBeCloseTo(10, 0);
    expect(metrics(s, "queue").oldestMessageAgeMs).toBeLessThanOrEqual(5_000);
  });

  it("bills its messages per request", () => {
    const s = runFor(viaQueue(10), 10, jobs(10)).snapshots.at(-1)!;
    expect(metrics(s, "queue").costPerHour).toBeCloseTo(
      (10 * 3_600 * (queue.costPerMillionRequests ?? 0)) / 1e6,
      9,
    );
  });
});

describe("broker backlog buckets", () => {
  it("merges arrivals within one second and keeps them in order", () => {
    let b = addArrivals([], 0, 0.1, 5);
    b = addArrivals(b, 0.1, 0.2, 5);
    expect(b).toHaveLength(1);
    b = addArrivals(b, 1, 1.1, 2);
    expect(b).toHaveLength(2);
    expect(backlogCount(b)).toBe(12);
  });

  it("takes the oldest first, moving a bucket's start by the share taken", () => {
    const b = takeOldest(addArrivals([], 0, 1, 10), 4);
    expect(backlogCount(b)).toBeCloseTo(6, 9);
    expect(b[0]!.fromSeconds).toBeCloseTo(0.4, 9);
    expect(oldestAgeMs(b, 2)).toBeCloseTo(1_600, 6);
    expect(oldestAgeMs([], 2)).toBe(0);
  });

  it("expires what arrived before the cutoff", () => {
    const { buckets, expired } = expireBefore(addArrivals([], 0, 1, 10), 0.3);
    expect(expired).toBeCloseTo(3, 9);
    expect(backlogCount(buckets)).toBeCloseTo(7, 9);
  });

  it("pulls just enough to bring a consumer to servers × batch", () => {
    const consumer = {
      servers: 2,
      serviceTimeMs: 500,
      downstreamMs: 0,
      queueCapacity: 500,
      inSystem: 3,
    };
    const dt = 0.1;
    const rate = pullRate(consumer, 10, dt);
    const next = serveQueue({
      arrivalRate: rate,
      servers: 2,
      serviceTimeMs: 500,
      queueCapacity: 500,
      timeoutMs: 30_000,
      dtSeconds: dt,
      inSystem: 3,
    });
    expect(next.inSystem).toBeCloseTo(20, 6);
    expect(pullRate({ ...consumer, servers: 0 }, 10, dt)).toBe(0);
  });
});
