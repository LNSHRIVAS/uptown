// Outcome routing and caches. A node with a hit rate h completes that share
// of the reads it serves itself (cache hits) and forwards the rest (misses),
// plus every write, downstream. A fail-open node (a cache) that is down is
// bypassed: its callers go straight to what is behind it.

import { describe, expect, it } from "vitest";
import { createSim, run, setNodeDown, step } from "./engine";
import { callShares, routeServed } from "./routing";
import { validateTopology } from "./topology";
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
const cache: ComponentSpec = {
  id: "cache",
  name: "Cache",
  concurrencyPerInstance: 50, // 50 × 1000 / 0.5 ms = 100,000 req/s
  serviceTimeMs: 0.5,
  costPerInstanceHour: 0.02,
  queueCapacity: 10_000,
  timeoutMs: 1_000,
  hitRate: 0.8,
  failOpen: true,
  aside: true,
};
const db: ComponentSpec = {
  id: "db",
  name: "Database",
  concurrencyPerInstance: 4, // 4 × 1000 / 20 ms = 200 req/s
  serviceTimeMs: 20,
  costPerInstanceHour: 0.2,
  queueCapacity: 1_000,
  timeoutMs: 30_000,
};
const app: ComponentSpec = {
  id: "app",
  name: "App server",
  concurrencyPerInstance: 20,
  serviceTimeMs: 50,
  costPerInstanceHour: 0.05,
  queueCapacity: 500,
  timeoutMs: 30_000,
};

const mix = (read = 0, write = 0, statics = 0) => ({
  read,
  write,
  static: statics,
});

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

/** cache → db, traffic straight into the cache. */
const cacheInFront = (extra: Partial<NodeInstance> = {}): Topology => ({
  nodes: [node("cache", cache, extra), node("db", db)],
  edges: [{ from: "cache", to: "db" }],
});

/** app → cache → db, or app → db when `withCache` is false. */
const appStack = (
  withCache: boolean,
  cacheExtra: Partial<NodeInstance> = {},
): Topology =>
  withCache
    ? {
        nodes: [
          node("app", app),
          node("cache", cache, cacheExtra),
          node("db", db),
        ],
        edges: [
          { from: "app", to: "cache" },
          { from: "cache", to: "db" },
        ],
      }
    : {
        nodes: [node("app", app), node("db", db)],
        edges: [{ from: "app", to: "db" }],
      };

const into = (to: string, read: number, write = 0): Traffic => [
  { to, rates: { read, write } },
];

const settled = (topology: Topology, traffic: Traffic, ticks = 300) =>
  run(createSim(topology, { seed: 1 }), ticks, traffic).snapshots.at(-1)!;

const liveInSystem = (sim: Sim) =>
  Object.values(sim.queues).reduce(
    (sum, m) => sum + m.read + m.write + m.static,
    0,
  );

describe("outcome routing in routeServed", () => {
  const edges: Edge[] = [{ from: "cache", to: "db" }];

  it("completes the hit share of reads at the node and forwards exactly the misses and every write", () => {
    const { forwarded, completed } = routeServed(mix(100, 25, 0), edges, {
      read: 0.8,
    });
    expect(completed).toEqual(mix(80, 0, 0));
    expect(forwarded.get("db")?.read).toBeCloseTo(20, 12);
    expect(forwarded.get("db")?.write).toBe(25);
  });

  it("splits the misses across the accepting edges by weight, like any traffic", () => {
    const { forwarded, completed } = routeServed(
      mix(100),
      [
        { from: "cache", to: "a", weight: 3 },
        { from: "cache", to: "b" },
      ],
      { read: 0.6 },
    );
    expect(completed.read).toBeCloseTo(60, 12);
    expect(forwarded.get("a")?.read).toBeCloseTo(30, 12);
    expect(forwarded.get("b")?.read).toBeCloseTo(10, 12);
  });

  it("with no hit share it routes exactly as before", () => {
    expect(routeServed(mix(10, 5), edges, {})).toEqual(
      routeServed(mix(10, 5), edges),
    );
  });

  it("callShares counts only the requests that call: hits call nothing", () => {
    // 90% reads, 80% of them hits: 0.9 × 0.2 + 0.1 = 0.28 of requests call.
    const [share] = callShares(mix(90, 10), edges, { read: 0.8 });
    expect(share).toBeCloseTo(0.28, 12);
  });
});

describe("a cache in the engine", () => {
  it("serves its hit rate of reads itself and sends the misses and all writes to the database", () => {
    const s = settled(cacheInFront(), into("cache", 100, 20));
    const c = metrics(s, "cache");
    expect(c.servedRate).toBeCloseTo(120, 9);
    expect(c.completedRate).toBeCloseTo(80, 9);
    expect(metrics(s, "db").arrivalRate).toBeCloseTo(20 + 20, 9);
    expect(metrics(s, "db").completedRate).toBeCloseTo(40, 9);
    expect(s.totals.throughput).toBeCloseTo(120, 6);
    expect(s.totals.errorRate).toBeLessThan(1e-9);
  });

  it("a lower hit rate raises the database's load in proportion to the misses", () => {
    const reads = 150;
    const writes = 10;
    const dbLoad = (hitRate: number) =>
      metrics(
        settled(cacheInFront({ hitRate }), into("cache", reads, writes)),
        "db",
      ).arrivalRate;
    for (const h of [1, 0.95, 0.8, 0.5, 0]) {
      expect(dbLoad(h)).toBeCloseTo(reads * (1 - h) + writes, 9);
    }
    // Halving the hit rate from 0.9 to 0.45 multiplies the read misses by 5.5.
    const misses = (h: number) => dbLoad(h) - writes;
    expect(misses(0.45) / misses(0.9)).toBeCloseTo(5.5, 9);
    // And the database's utilization moves with it.
    const util = (h: number) =>
      metrics(settled(cacheInFront({ hitRate: h }), into("cache", reads)), "db")
        .utilization;
    expect(util(0.5) / util(0.75)).toBeCloseTo(2, 6);
  });

  it("a node's hit rate overrides its component's default", () => {
    const s = settled(cacheInFront({ hitRate: 0.25 }), into("cache", 100));
    expect(metrics(s, "cache").completedRate).toBeCloseTo(25, 9);
    expect(metrics(s, "db").arrivalRate).toBeCloseTo(75, 9);
  });

  it("is a queueing node: overloaded, it queues, slows down and fails requests itself", () => {
    const tiny: ComponentSpec = {
      ...cache,
      concurrencyPerInstance: 1,
      serviceTimeMs: 10,
    }; // 100 req/s
    const ok = settled(
      {
        nodes: [node("cache", tiny), node("db", db)],
        edges: [{ from: "cache", to: "db" }],
      },
      into("cache", 50),
    );
    const over = settled(
      {
        nodes: [node("cache", tiny), node("db", db)],
        edges: [{ from: "cache", to: "db" }],
      },
      into("cache", 150),
      600,
    );
    // Cache-aside: its slot is held for its own 10 ms lookup only.
    expect(metrics(ok, "cache").effectiveServiceMs).toBe(10);
    expect(metrics(ok, "cache").utilization).toBeCloseTo((50 * 10) / 1000, 6);
    expect(metrics(over, "cache").utilization).toBeGreaterThan(0.99);
    // Its wait runs up to the 1 s timeout, where requests start failing.
    expect(metrics(over, "cache").p99Ms).toBeGreaterThan(tiny.timeoutMs);
    expect(metrics(over, "cache").p99Ms).toBeGreaterThan(
      5 * metrics(ok, "cache").p99Ms!,
    );
    expect(metrics(over, "cache").errorRate).toBeGreaterThan(40);
    // It can only pass on misses of what it serves: the database is spared.
    expect(metrics(over, "db").arrivalRate).toBeLessThanOrEqual(20 + 1e-6);
  });

  it("cuts the app's thread time: hits answer in the cache's fraction of a millisecond", () => {
    const traffic = into("app", 100);
    const direct = settled(appStack(false), traffic);
    const cached = settled(appStack(true), traffic);
    const dbDirect = metrics(direct, "db");
    expect(metrics(direct, "app").downstreamMs).toBeCloseTo(
      dbDirect.responseMs,
      6,
    );
    // D = R_cache = S_cache + misses × R_db; the cache's own slots wait on nothing.
    const c = metrics(cached, "cache");
    expect(c.downstreamMs).toBe(0);
    expect(c.responseMs).toBeCloseTo(
      0.5 + 0.2 * metrics(cached, "db").responseMs,
      3,
    );
    expect(metrics(cached, "app").downstreamMs).toBeCloseTo(c.responseMs, 6);
    expect(metrics(cached, "app").downstreamMs).toBeLessThan(
      0.3 * metrics(direct, "app").downstreamMs,
    );
    expect(metrics(cached, "app").effectiveServiceMs).toBeLessThan(
      metrics(direct, "app").effectiveServiceMs,
    );
    expect(metrics(cached, "db").utilization).toBeCloseTo(
      0.2 * dbDirect.utilization,
      6,
    );
  });

  it("rejects a hit rate outside 0 to 1", () => {
    for (const hitRate of [-0.1, 1.5, Number.NaN]) {
      expect(() => validateTopology(cacheInFront({ hitRate }))).toThrow(
        /hitRate/,
      );
      expect(() =>
        validateTopology({
          nodes: [node("c", { ...cache, hitRate })],
          edges: [],
        }),
      ).toThrow(/hitRate/);
    }
  });
});

describe("cache-aside: the caller waits on the database, not the cache", () => {
  // The review's probe: plenty of app threads, a cache, and a database that
  // is slow and nearly saturated by the misses and writes (6.4 of 6.7 req/s).
  const slowDb: ComponentSpec = {
    ...db,
    serviceTimeMs: 300,
    concurrencyPerInstance: 2,
  };
  const probe = (aside: boolean): Topology => ({
    nodes: [
      node("app", app, { instances: 20 }),
      node("cache", { ...cache, aside, hitRate: 0.93 }),
      node("db", slowDb),
    ],
    edges: [
      { from: "app", to: "cache" },
      { from: "cache", to: "db" },
    ],
  });
  const traffic = into("app", 20, 5);
  const aside = settled(probe(true), traffic, 3_000);
  const through = settled(probe(false), traffic, 3_000);

  it("the cache's utilization reflects only its own lookups", () => {
    const c = metrics(aside, "cache");
    expect(c.utilization).toBeCloseTo(
      (25 * cache.serviceTimeMs) / 1000 / 50,
      9,
    );
    expect(c.effectiveServiceMs).toBe(cache.serviceTimeMs);
    expect(c.downstreamMs).toBe(0);
    expect(c.inCall).toBe(0);
    // Read-through, by contrast, holds the cache's slots for the db call.
    expect(metrics(through, "cache").utilization).toBeGreaterThan(
      100 * c.utilization,
    );
  });

  it("the app's thread is held for the database's wait on misses and writes", () => {
    const a = metrics(aside, "app");
    const c = metrics(aside, "cache");
    const d = metrics(aside, "db");
    const missShare = (20 * 0.07 + 5) / 25;
    expect(d.arrivalRate).toBeCloseTo(25 * missShare, 4);
    expect(d.responseMs).toBeGreaterThan(1_000);
    expect(c.responseMs).toBeCloseTo(
      cache.serviceTimeMs + missShare * d.responseMs,
      1,
    );
    expect(a.downstreamMs).toBeCloseTo(c.responseMs, 1); // one-tick lag
    expect(a.inCall).toBeCloseTo((a.servedRate * a.downstreamMs) / 1000, 6);
    expect(a.inCall).toBeGreaterThan(
      (25 * missShare * d.responseMs) / 1000 - 0.5,
    );
  });

  it("a database slower than the cache's 1 s timeout does not fail requests at the cache", () => {
    expect(metrics(aside, "db").responseMs).toBeGreaterThan(cache.timeoutMs);
    expect(metrics(aside, "cache").errorRate).toBeLessThan(1e-9);
    expect(metrics(aside, "cache").wastedRate).toBeLessThan(1e-9);
    // The few errors left are the busy database's own queue timeouts.
    expect(aside.totals.errorRate).toBeCloseTo(
      metrics(aside, "db").errorRate,
      9,
    );
    expect(aside.totals.throughput).toBeCloseTo(25, 1);
    // Read-through, by contrast, the cache's own slots wait on the database
    // up to its 1 s timeout on every miss and write, and those fail there
    // (per-path timeouts), while its hits answer in time.
    const missShare = (20 * 0.07 + 5) / 25;
    const t = metrics(through, "cache");
    expect(t.downstreamMs).toBeCloseTo(missShare * cache.timeoutMs, -1);
    expect(t.errorRate).toBeCloseTo(25 * missShare, 0);
  });
});

describe("a down cache", () => {
  it("is bypassed: every request, reads included, goes to the database, and none fail", () => {
    const s = settled(cacheInFront({ down: true }), into("cache", 100, 20));
    const c = metrics(s, "cache");
    expect(c.down).toBe(true);
    expect(c.completedRate).toBe(0);
    expect(c.errorRate).toBe(0);
    expect(c.utilization).toBe(0);
    expect(metrics(s, "db").arrivalRate).toBeCloseTo(120, 9);
    expect(s.totals.throughput).toBeCloseTo(120, 6);
    // It still bills its instance.
    expect(c.costPerHour).toBe(cache.costPerInstanceHour);
  });

  it("holds its callers for the database's full response instead of the cache's", () => {
    const traffic = into("app", 100);
    const up = settled(appStack(true), traffic);
    const down = settled(appStack(true, { down: true }), traffic);
    const direct = settled(appStack(false), traffic);
    expect(metrics(down, "cache").responseMs).toBeCloseTo(
      metrics(down, "db").responseMs,
      6,
    );
    expect(metrics(down, "app").downstreamMs).toBeCloseTo(
      metrics(direct, "app").downstreamMs,
      6,
    );
    expect(metrics(down, "app").downstreamMs).toBeGreaterThan(
      3 * metrics(up, "app").downstreamMs,
    );
    expect(metrics(down, "db").utilization).toBeCloseTo(
      metrics(direct, "db").utilization,
      6,
    );
  });

  it("going down mid-run hands what it held downstream; back up, the hit split returns, and the books balance", () => {
    const traffic = into("cache", 100, 20);
    const dt = 0.1;
    let sim = createSim(cacheInFront(), { seed: 1 });
    let balance = 0;
    const dbLoad: number[] = [];
    for (let i = 0; i < 600; i++) {
      if (i === 200) sim = setNodeDown(sim, "cache", true);
      if (i === 400) sim = setNodeDown(sim, "cache", false);
      const { sim: next, snapshot } = step(sim, traffic);
      sim = next;
      const { offeredRate, throughput, errorRate } = snapshot.totals;
      expect(errorRate).toBeLessThan(1e-9);
      balance += (offeredRate - throughput - errorRate) * dt;
      dbLoad.push(metrics(snapshot, "db").arrivalRate);
    }
    expect(dbLoad[199]).toBeCloseTo(40, 6);
    expect(dbLoad[399]).toBeCloseTo(120, 6);
    expect(dbLoad[599]).toBeCloseTo(40, 6);
    expect(balance).toBeCloseTo(liveInSystem(sim), 6);
  });

  it("a down node that does not fail open still fails what reaches it", () => {
    const closed: ComponentSpec = { ...cache, failOpen: false };
    const s = settled(
      {
        nodes: [node("cache", closed, { down: true }), node("db", db)],
        edges: [{ from: "cache", to: "db" }],
      },
      into("cache", 100),
    );
    expect(metrics(s, "cache").errorRate).toBeCloseTo(100, 9);
    expect(metrics(s, "db").arrivalRate).toBe(0);
  });

  it("with nothing behind it to fall back on, its requests fail", () => {
    const s = settled(
      { nodes: [node("cache", cache, { down: true })], edges: [] },
      into("cache", 100),
    );
    expect(metrics(s, "cache").errorRate).toBeCloseTo(100, 9);
    expect(s.totals.throughput).toBe(0);
  });
});
