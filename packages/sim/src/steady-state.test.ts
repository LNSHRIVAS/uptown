// Steady-state regression: the numbers a few busy chains settle to.

import { describe, expect, it } from "vitest";
import { createSim, run } from "./engine";
import type {
  ComponentSpec,
  NodeInstance,
  NodeMetrics,
  Snapshot,
  Topology,
} from "./types";

const app: ComponentSpec = {
  id: "app",
  name: "App server",
  concurrencyPerInstance: 4,
  serviceTimeMs: 20,
  costPerInstanceHour: 0.5,
  queueCapacity: 50,
  timeoutMs: 1_000,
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

function metrics(s: Snapshot, id: string): NodeMetrics {
  const m = s.nodes.find((n) => n.nodeId === id);
  if (m === undefined) throw new Error(`no metrics for ${id}`);
  return m;
}

const runFor = (
  topology: Topology,
  ticks: number,
  traffic: Parameters<typeof run>[2],
) => run(createSim(topology, { seed: 1 }), ticks, traffic);

// Steady-state numbers recorded from the previous (sequential) model on
// main, before two-phase callers: the redesign moves where requests wait,
// not how long they wait or how many get served.
describe("steady state matches the sequential model", () => {
  const close = (actual: number, expected: number, label: string) =>
    expect(
      Math.abs(actual - expected),
      `${label}: ${actual} vs ${expected}`,
    ).toBeLessThanOrEqual(1e-3 * Math.max(1, Math.abs(expected)));

  const chain: Topology = {
    nodes: [
      node("lb", {
        id: "lb",
        name: "LB",
        concurrencyPerInstance: 256,
        serviceTimeMs: 0.4,
        costPerInstanceHour: 0,
        queueCapacity: 511,
        timeoutMs: 60_000,
      }),
      node(
        "app",
        {
          id: "app",
          name: "App",
          concurrencyPerInstance: 3,
          serviceTimeMs: 200,
          costPerInstanceHour: 0,
          queueCapacity: 511,
          timeoutMs: 30_000,
        },
        3,
      ),
      node("db", {
        id: "db",
        name: "DB",
        concurrencyPerInstance: 2,
        serviceTimeMs: 50,
        costPerInstanceHour: 0,
        queueCapacity: 511,
        timeoutMs: 30_000,
      }),
    ],
    edges: [
      { from: "lb", to: "app" },
      { from: "app", to: "db" },
    ],
  };
  type Golden = Record<
    string,
    { u: number; q: number; p50: number; p99: number; D: number; R: number }
  >;
  const golden: Record<number, { p50: number; p99: number; nodes: Golden }> = {
    15: {
      p50: 259.0142327142438,
      p99: 307.631723338689,
      nodes: {
        lb: {
          u: 0.015400061180736509,
          q: 0,
          p50: 262.8277108179031,
          p99: 262.8277108179031,
          D: 262.4277108179031,
          R: 262.8277108179031,
        },
        app: {
          u: 0.43275353224119273,
          q: 0.04163387209781071,
          p50: 261.5760127487418,
          p99: 272.43419044552104,
          D: 59.65211934471573,
          R: 262.4277108179031,
        },
        db: {
          u: 0.3749999999999998,
          q: 0.1447817901707358,
          p50: 56.69033931021781,
          p99: 94.44965223788377,
          D: 0,
          R: 59.65211934471573,
        },
      },
    },
    25: {
      p50: 318.9094422554363,
      p99: 705.5668819867947,
      nodes: {
        lb: {
          u: 0.03410529615195183,
          q: 0,
          p50: 349.2382325959868,
          p99: 349.2382325959868,
          D: 348.8382325959868,
          R: 349.2382325959868,
        },
        app: {
          u: 0.7881437601094591,
          q: 1.6276619739145384,
          p50: 328.8601259643452,
          p99: 583.5581694449156,
          D: 83.73175363940524,
          R: 348.8382325959868,
        },
        db: {
          u: 0.625,
          q: 0.8432938409851309,
          p50: 73.38106993049641,
          p99: 205.34046618128428,
          D: 0,
          R: 83.73175363940524,
        },
      },
    },
  };

  for (const rate of [15, 25]) {
    it(`load balancer → app servers → database at ${rate} req/s`, () => {
      const s = runFor(chain, 3_000, [
        { to: "lb", rates: { read: rate } },
      ]).snapshots.at(-1)!;
      const g = golden[rate]!;
      close(s.totals.throughput, rate, "throughput");
      close(s.totals.p50Ms!, g.p50, "p50");
      close(s.totals.p99Ms!, g.p99, "p99");
      for (const [id, n] of Object.entries(g.nodes)) {
        const m = metrics(s, id);
        close(m.servedRate, rate, `${id}.servedRate`);
        close(m.utilization, n.u, `${id}.utilization`);
        close(m.queueDepth, n.q, `${id}.queueDepth`);
        close(m.p50Ms!, n.p50, `${id}.p50`);
        close(m.p99Ms!, n.p99, `${id}.p99`);
        close(m.downstreamMs, n.D, `${id}.downstreamMs`);
        close(m.responseMs, n.R, `${id}.responseMs`);
      }
    });
  }

  // Every request that times out at the app still calls the db (CLAUDE.md,
  // Stale requests), so the db's wasted work equals the app's timeouts.
  it("callers that time out waste the same downstream work", () => {
    const impatient: ComponentSpec = {
      ...app,
      concurrencyPerInstance: 8,
      timeoutMs: 500,
    };
    const db: ComponentSpec = {
      id: "db",
      name: "DB",
      concurrencyPerInstance: 2,
      serviceTimeMs: 50,
      costPerInstanceHour: 1,
      queueCapacity: 50,
      timeoutMs: 60_000,
    };
    const t: Topology = {
      nodes: [node("app", impatient), node("db", db)],
      edges: [{ from: "app", to: "db" }],
    };
    const s = runFor(t, 3_000, [
      { to: "app", rates: { read: 34 } },
    ]).snapshots.at(-1)!;
    const a = metrics(s, "app");
    const d = metrics(s, "db");
    close(s.totals.throughput, 32.26016121054352, "throughput");
    close(a.errorRate, 1.7398387894564746, "app.errorRate");
    close(a.utilization, 0.8571688510308103, "app.utilization");
    close(a.queueDepth, 3.64084150592047, "app.queueDepth");
    close(a.p99Ms!, 520, "app.p99");
    close(a.responseMs, 308.77036218138096, "app.responseMs");
    close(d.wastedRate, 1.7398387894564749, "db.wastedRate");
    close(d.utilization, 0.85, "db.utilization");
    close(d.queueDepth, 4.477350808246483, "db.queueDepth");
    close(d.responseMs, 181.68678847783772, "db.responseMs");
  });
});
