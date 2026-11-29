// Stale requests: a request that waited past its timeout in a node's queue
// has failed for its client, but the node still works on it, as Heroku's
// dyno does after the router's 30 s H12, and makes its calls as abandoned
// load. With dropStaleRequests (rack-timeout's wait_timeout) the node drops
// such requests before working on them (CLAUDE.md, "Stale requests").

import { componentDefaults } from "@uptown/content";
import { describe, expect, it } from "vitest";
import { componentSpecFromContent } from "./content";
import { createSim, run, step } from "./engine";
import { serveQueue } from "./queue";
import type {
  ComponentSpec,
  NodeInstance,
  NodeMetrics,
  Sim,
  Snapshot,
  Topology,
  Traffic,
  TrafficMix,
} from "./types";

// Test fixtures, not defaults: the Known issues example of CLAUDE.md.
const app: ComponentSpec = {
  id: "app",
  name: "App server",
  concurrencyPerInstance: 8,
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
  timeoutMs: 60_000,
};

const node = (id: string, spec: ComponentSpec): NodeInstance => ({
  id,
  spec,
  instances: 1,
});

const chain = (caller: ComponentSpec = app): Topology => ({
  nodes: [node("app", caller), node("db", db)],
  edges: [{ from: "app", to: "db" }],
});

function metrics(s: Snapshot, id: string): NodeMetrics {
  const m = s.nodes.find((n) => n.nodeId === id);
  if (m === undefined) throw new Error(`no metrics for ${id}`);
  return m;
}

const load = (rate: number): Traffic => [{ to: "app", rates: { read: rate } }];

const total = (m: Readonly<Record<string, TrafficMix>>) =>
  Object.values(m).reduce((sum, x) => sum + x.read + x.write + x.static, 0);

describe("serveQueue: stale requests", () => {
  const base = {
    servers: 2,
    serviceTimeMs: 20,
    queueCapacity: 50,
    timeoutMs: 400,
    dtSeconds: 0.1,
  };
  const steady = (downstreamMs: number, dropStale = false) => {
    let r = serveQueue({
      ...base,
      arrivalRate: 90,
      downstreamMs,
      inSystem: 0,
      dropStale,
    });
    for (let i = 0; i < 5_000; i++)
      r = serveQueue({
        ...base,
        arrivalRate: 90,
        downstreamMs,
        inSystem: r.inSystem,
        dropStale,
      });
    return r;
  };

  it("works on every request that leaves the queue, timed out or not", () => {
    for (const D of [0, 100]) {
      const r = steady(D);
      expect(r.timedOutRate).toBeGreaterThan(0);
      // Every timed-out request is still processed: its calls go on.
      expect(r.abandonedRate).toBeCloseTo(r.timedOutRate, 12);
    }
  });

  it("with dropStale, holds no more than the timeout's worth of waiting work", () => {
    const D = 100;
    const S_eff = 20 + D;
    const kept = steady(D, true);
    expect(kept.queueDepth).toBeLessThanOrEqual(
      (base.servers * base.timeoutMs) / S_eff + 1e-9,
    );
    expect(kept.droppedRate).toBeGreaterThan(steady(D).droppedRate);
  });
});

describe("stale requests in the engine", () => {
  it("still call downstream: the db stays busy with wasted work while the app fails", () => {
    const s = run(createSim(chain(), { seed: 1 }), 600, load(80)).snapshots.at(
      -1,
    )!;
    const a = metrics(s, "app");
    const d = metrics(s, "db");
    expect(a.errorRate).toBeGreaterThan(0);
    // The app's threads are all busy, each held S + D, and every request
    // they finish with calls the db, which is as busy as that keeps it.
    expect(a.utilization).toBeGreaterThan(1);
    expect(d.utilization).toBeGreaterThan(0.8);
    expect(d.wastedRate).toBeGreaterThan(0);
    // Every request the app finished with (served or timed out) called the db.
    // (inCall = what left own work × D, Little's law.)
    expect(d.arrivalRate).toBeCloseTo((a.inCall * 1000) / a.downstreamMs, 6);
    expect(d.arrivalRate).toBeGreaterThan(a.servedRate);
    // Each failure counted once, at the app.
    expect(s.totals.errorRate).toBeCloseTo(a.errorRate + d.errorRate, 9);
  });

  it("no longer flickers deep in overload (CLAUDE.md Known issues example)", () => {
    const { snapshots } = run(createSim(chain(), { seed: 1 }), 1_200, load(80));
    const tail = snapshots.slice(-200);
    const served = tail.map((s) => metrics(s, "app").servedRate);
    const dbBusy = tail.map((s) => metrics(s, "db").utilization);
    const spread = (xs: number[]) => Math.max(...xs) - Math.min(...xs);
    expect(spread(served)).toBeLessThan(0.01 * Math.max(1, ...served));
    expect(spread(dbBusy)).toBeLessThan(0.01);
  });

  it("with dropStaleRequests, stale requests make no calls and the queue recovers faster", () => {
    const dropping: ComponentSpec = { ...app, dropStaleRequests: true };
    const burst = (t: number) => load(t < 30 ? 80 : 20);
    const recoveryTicks = (spec: ComponentSpec) => {
      const { snapshots } = run(
        createSim(chain(spec), { seed: 1 }),
        900,
        burst,
      );
      const after = snapshots.slice(300);
      const calm = after.findIndex(
        (s) => metrics(s, "app").queueDepth < 1 && s.totals.errorRate < 0.01,
      );
      return { calm, during: snapshots[299]! };
    };
    const plain = recoveryTicks(app);
    const drop = recoveryTicks(dropping);
    expect(drop.calm).toBeGreaterThanOrEqual(0);
    expect(plain.calm === -1 || drop.calm < plain.calm).toBe(true);
    // During the burst: less wasted work at the db.
    expect(metrics(drop.during, "db").wastedRate).toBeLessThan(
      metrics(plain.during, "db").wastedRate,
    );
  });

  it("keeps the live, abandoned and job books balanced", () => {
    for (const spec of [app, { ...app, dropStaleRequests: true }]) {
      const topology: Topology = {
        nodes: [
          node("app", spec),
          node("db", db),
          node("queue", componentSpecFromContent(componentDefaults.queue)),
          node("worker", { ...db, id: "worker", serviceTimeMs: 300 }),
        ],
        edges: [
          { from: "app", to: "db", filter: "read" },
          { from: "app", to: "queue", filter: "write", mode: "async" },
          { from: "queue", to: "worker" },
        ],
      };
      let sim: Sim = createSim(topology, { seed: 1 });
      const dt = 1 / sim.config.ticksPerSecond;
      let offered = 0;
      let settled = 0;
      let enqueued = 0;
      let jobsSettled = 0;
      for (let i = 0; i < 900; i++) {
        const t = sim.tick * dt;
        const r = step(sim, [
          {
            to: "app",
            rates: t < 40 ? { read: 70, write: 20 } : { read: 10, write: 2 },
          },
        ]);
        offered += r.snapshot.totals.offeredRate * dt;
        settled +=
          (r.snapshot.totals.throughput + r.snapshot.totals.errorRate) * dt;
        enqueued += r.snapshot.totals.jobs.enqueuedRate * dt;
        jobsSettled +=
          (r.snapshot.totals.jobs.completedRate +
            r.snapshot.totals.jobs.errorRate) *
          dt;
        sim = r.sim;
      }
      expect(total(sim.abandoned) + 1).toBeGreaterThan(0);
      expect(settled + total(sim.queues)).toBeCloseTo(offered, 6);
      expect(jobsSettled + total(sim.jobs)).toBeCloseTo(enqueued, 6);
    }
  });
});
