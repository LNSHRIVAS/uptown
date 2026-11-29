// Per-path timeouts. A caller's requests take different paths below it (a
// cache hit answers in under a millisecond, a miss waits on the database),
// and each path is checked against the caller's timeout on its own: a slow
// miss times out even when fast hits keep the mean downstream time low.

import exportScenario from "@uptown/content/scenarios/database-cascade-cache-export.json";
import { describe, expect, it } from "vitest";
import { createSim, run } from "./engine";
import { parseScenario, runScenario } from "./scenario";
import { serveQueue } from "./queue";
import type {
  ComponentSpec,
  NodeInstance,
  NodeMetrics,
  ResponsePath,
  Snapshot,
  Topology,
  Traffic,
} from "./types";

// Test fixtures, not defaults: real component numbers live in @uptown/content.
const cache: ComponentSpec = {
  id: "cache",
  name: "Cache",
  concurrencyPerInstance: 50,
  serviceTimeMs: 0.5,
  costPerInstanceHour: 0.02,
  queueCapacity: 10_000,
  timeoutMs: 1_000,
  hitRate: 0.9,
  failOpen: true,
  aside: true,
};
// Slow but never queueing: 400 servers at 2 s each take 200 req/s.
const slowDb: ComponentSpec = {
  id: "db",
  name: "Slow database",
  concurrencyPerInstance: 400,
  serviceTimeMs: 2_000,
  costPerInstanceHour: 0.2,
  queueCapacity: 1_000,
  timeoutMs: 30_000,
};
const fastDb: ComponentSpec = { ...slowDb, id: "fast", serviceTimeMs: 5 };
// Plenty of threads, so the app never queues: what fails is its timeout.
const app: ComponentSpec = {
  id: "app",
  name: "App server",
  concurrencyPerInstance: 200,
  serviceTimeMs: 50,
  costPerInstanceHour: 0.05,
  queueCapacity: 500,
  timeoutMs: 1_000,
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

const reads = (rps: number): Traffic => [
  { to: "app", rates: { read: rps, write: 0, static: 0 } },
];
const mixed = (read: number, write: number): Traffic => [
  { to: "app", rates: { read, write, static: 0 } },
];

/** app → cache (cache-aside, 90% hits) → db. */
const cachedStack = (db: ComponentSpec): Topology => ({
  nodes: [node("app", app), node("cache", cache), node("db", db)],
  edges: [
    { from: "app", to: "cache" },
    { from: "cache", to: "db" },
  ],
});

const settle = (topology: Topology, traffic: Traffic, ticks = 300) =>
  run(createSim(topology, { seed: 1 }), ticks, traffic);

describe("serveQueue with downstream paths", () => {
  const base = {
    arrivalRate: 10,
    servers: 200,
    serviceTimeMs: 50,
    queueCapacity: 500,
    timeoutMs: 1_000,
    dtSeconds: 0.1,
    inSystem: 0.5,
  };

  it("times out the slow path even when the mean is far below the timeout", () => {
    // 90% answer in 1 ms, 10% in 2 s: the mean, ~200 ms, is well inside 1 s.
    const paths = [
      { share: 0.9, ms: 1 },
      { share: 0.1, ms: 2_000 },
    ];
    const q = serveQueue({
      ...base,
      downstreamPaths: paths,
      downstreamMs: 101,
    });
    const outflow = q.servedRate + q.timedOutRate;
    expect(q.timedOutRate / outflow).toBeCloseTo(0.1, 3);
  });

  it("matches a single path of D when given one", () => {
    const one = serveQueue({ ...base, downstreamMs: 300 });
    const asPath = serveQueue({
      ...base,
      downstreamMs: 300,
      downstreamPaths: [{ share: 1, ms: 300 }],
    });
    expect(asPath).toEqual(one);
  });

  it("does not time out a path that answers inside the timeout", () => {
    const q = serveQueue({
      ...base,
      downstreamMs: 80,
      downstreamPaths: [
        { share: 0.9, ms: 1 },
        { share: 0.1, ms: 800 },
      ],
    });
    expect(q.timedOutRate).toBeLessThan(1e-9);
  });
});

describe("per-path timeouts through a cache", () => {
  it("fails the misses that wait past the app's timeout while hits succeed", () => {
    // The app's mean D is 0.9 × ~0.5 ms + 0.1 × 1 s (capped) ≈ 100 ms, far
    // inside its 1 s timeout, but every miss waits 2 s on the database.
    const { snapshots } = settle(cachedStack(slowDb), reads(20));
    const last = snapshots.at(-1)!;
    const a = metrics(last, "app");
    expect(a.downstreamMs).toBeLessThan(app.timeoutMs / 5);
    expect(a.errorRate).toBeCloseTo(2, 1); // the 10% that miss
    expect(last.totals.throughput).toBeCloseTo(18, 1); // the 90% that hit
    expect(last.totals.errorFraction).toBeCloseTo(0.1, 2);
  });

  it("holds the thread at most the timeout on a slow path: D is the mean of the capped paths", () => {
    const { snapshots } = settle(cachedStack(slowDb), reads(20));
    const a = metrics(snapshots.at(-1)!, "app");
    // 0.9 × hit (~0.5 ms) + 0.1 × min(~2 s, 1 s).
    expect(a.downstreamMs).toBeGreaterThan(0.1 * app.timeoutMs);
    expect(a.downstreamMs).toBeLessThan(0.1 * app.timeoutMs + 2);
  });

  it("lets every request through when the misses answer in time", () => {
    const { snapshots } = settle(cachedStack(fastDb), reads(20));
    const last = snapshots.at(-1)!;
    expect(last.totals.errorRate).toBeLessThan(1e-6);
    expect(last.totals.throughput).toBeCloseTo(20, 3);
  });

  it("publishes each node's response paths by request type, whose mean is its responseMs", () => {
    const { sim, snapshots } = settle(cachedStack(slowDb), mixed(18, 2));
    const readPaths = sim.responsePaths["cache"]!.read;
    const writePaths = sim.responsePaths["cache"]!.write;
    const sum = (ps: readonly ResponsePath[], f: (p: ResponsePath) => number) =>
      ps.reduce((s, p) => s + f(p), 0);
    expect(sum(readPaths, (p) => p.share)).toBeCloseTo(1, 9);
    expect(sum(writePaths, (p) => p.share)).toBeCloseTo(1, 9);
    // Reads: a fast hit path and a slow miss path, not one blended mean.
    const answered = readPaths.filter((p) => p.outcome === "answered");
    const forwarded = readPaths.filter((p) => p.outcome === "forwarded");
    expect(sum(answered, (p) => p.share)).toBeCloseTo(0.9, 3);
    expect(sum(forwarded, (p) => p.share)).toBeCloseTo(0.1, 3);
    expect(Math.max(...answered.map((p) => p.ms))).toBeLessThan(10);
    expect(Math.min(...forwarded.map((p) => p.ms))).toBeGreaterThan(
      slowDb.serviceTimeMs,
    );
    // Writes always go on to the database.
    expect(
      sum(writePaths, (p) => (p.outcome === "forwarded" ? p.share : 0)),
    ).toBe(1);
    // The mix-weighted mean is the node's mean response.
    const mean =
      0.9 * sum(readPaths, (p) => p.share * p.ms) +
      0.1 * sum(writePaths, (p) => p.share * p.ms);
    expect(mean).toBeCloseTo(sim.responseMs["cache"]!, 3);
    expect(metrics(snapshots.at(-1)!, "cache").responseMs).toBeCloseTo(
      sim.responseMs["cache"]!,
      9,
    );
  });

  it("fails every write and only the read misses: the timeout follows the request type", () => {
    const last = settle(cachedStack(slowDb), mixed(18, 2)).snapshots.at(-1)!;
    // 18 × 0.1 read misses + 2 writes time out at the app.
    expect(metrics(last, "app").errorRate).toBeCloseTo(3.8, 1);
    expect(last.totals.throughput).toBeCloseTo(16.2, 1);
  });

  it("tells the cache which requests are late, so only hits complete and the database works on abandoned misses", () => {
    const last = settle(cachedStack(slowDb), mixed(18, 2)).snapshots.at(-1)!;
    const c = metrics(last, "cache");
    const d = metrics(last, "db");
    expect(c.completedRate).toBeCloseTo(16.2, 1);
    // Every request reaching the database has timed out at the app already.
    // (What is left is the tail of the first ticks' requests, draining.)
    expect(d.servedRate).toBeLessThan(1e-6);
    expect(d.wastedRate).toBeCloseTo(3.8, 1);
  });
});

describe("per-path timeouts across edges", () => {
  // Reads go to a fast store, writes to a slow one that answers past the
  // app's timeout.
  const split: Topology = {
    nodes: [node("app", app), node("fast", fastDb), node("slow", slowDb)],
    edges: [
      { from: "app", to: "fast", filter: "read" },
      { from: "app", to: "slow", filter: "write" },
    ],
  };
  const traffic: Traffic = [
    { to: "app", rates: { read: 18, write: 2, static: 0 } },
  ];

  it("fails only the requests on the slow edge", () => {
    const last = settle(split, traffic).snapshots.at(-1)!;
    expect(metrics(last, "app").errorRate).toBeCloseTo(2, 1);
    expect(last.totals.throughput).toBeCloseTo(18, 1);
  });

  it("sends the timed-out requests down the slow edge as abandoned load, and only live ones down the fast edge", () => {
    const last = settle(split, traffic).snapshots.at(-1)!;
    const fast = metrics(last, "fast");
    const slow = metrics(last, "slow");
    expect(fast.servedRate).toBeCloseTo(18, 1);
    expect(fast.wastedRate).toBeLessThan(1e-6);
    // The slow store still does the writes nobody waits for any more.
    expect(slow.wastedRate).toBeCloseTo(2, 1);
    expect(slow.servedRate).toBeLessThan(1e-6);
  });

  it("conserves live requests", () => {
    const { snapshots } = settle(split, traffic);
    const last = snapshots.at(-1)!;
    expect(last.totals.throughput + last.totals.errorRate).toBeCloseTo(20, 2);
  });
});

describe("the report-export scenario: a slow database behind a cache", () => {
  const seconds: Snapshot[] = [];
  runScenario(parseScenario(exportScenario), (s) => seconds.push(s));
  const at = (t: number) => seconds[t - 1]!;
  const apps = ["app1", "app2", "app3"];
  const sumOver = (s: Snapshot, f: (m: NodeMetrics) => number) =>
    apps.reduce((sum, id) => sum + f(metrics(s, id)), 0);
  const missShare = 0.9 * 0.07 + 0.1; // read misses and every write

  it("is calm before and after the export", () => {
    for (const t of [30, 60, 200]) {
      expect(at(t).totals.errorRate).toBeLessThan(1e-6);
      expect(at(t).totals.throughput).toBeCloseTo(40, 1);
    }
  });

  it("during the export, misses and writes time out at the app while hits answer", () => {
    const s = at(140);
    const db = metrics(s, "db");
    expect(db.responseMs).toBeGreaterThan(1_000); // past the app's 1 s
    // The app's mean D stays far below its timeout...
    for (const id of apps)
      expect(metrics(s, id).downstreamMs).toBeLessThan(250);
    // ...yet the share on the slow path fails, and about only that.
    expect(sumOver(s, (m) => m.errorRate)).toBeCloseTo(40 * missShare, 0);
    expect(metrics(s, "cache").completedRate).toBeCloseTo(
      40 * (1 - missShare),
      0,
    );
    // The app servers are busy, not saturated.
    for (const id of apps) expect(metrics(s, id).utilization).toBeLessThan(0.9);
  });
});
