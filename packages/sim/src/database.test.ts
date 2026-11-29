// The database component: a PostgreSQL-like primary. Reads and writes take
// different service times, so a node's service time follows its request
// mix; its concurrency is its connection pool, not instance threads.

import { componentDefaults } from "@uptown/content";
import { describe, expect, it } from "vitest";
import { componentSpecFromContent } from "./content";
import { createSim, run } from "./engine";
import { mixServiceTimeMs, serviceTimeFor } from "./service";
import { validateTopology } from "./topology";
import type {
  ComponentSpec,
  NodeInstance,
  NodeMetrics,
  Snapshot,
  Topology,
  Traffic,
} from "./types";

// Test fixture, not a default: real numbers live in @uptown/content.
const db: ComponentSpec = {
  id: "db",
  name: "Database",
  concurrencyPerInstance: 10, // the pool
  serviceTimeMs: 10,
  readServiceTimeMs: 10, // pool capacity 10 × 1000 / 10 = 1,000 reads/s
  writeServiceTimeMs: 40, // 10 × 1000 / 40 = 250 writes/s
  costPerInstanceHour: 0.2,
  queueCapacity: 50,
  timeoutMs: 60_000,
};

const mix = (read = 0, write = 0, statics = 0) => ({
  read,
  write,
  static: statics,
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

function last(topology: Topology, traffic: Traffic, ticks = 3_000): Snapshot {
  return run(createSim(topology, { seed: 1 }), ticks, traffic).snapshots.at(
    -1,
  )!;
}

const dbAlone = (spec: ComponentSpec = db): Topology => ({
  nodes: [node("db", spec)],
  edges: [],
});

describe("service time by request type", () => {
  it("each type takes its own service time; one without its own takes serviceTimeMs", () => {
    expect(serviceTimeFor(db, "read")).toBe(10);
    expect(serviceTimeFor(db, "write")).toBe(40);
    expect(serviceTimeFor(db, "static")).toBe(10);
    const plain: ComponentSpec = {
      ...db,
      readServiceTimeMs: undefined,
      writeServiceTimeMs: undefined,
      serviceTimeMs: 25,
    };
    expect(serviceTimeFor(plain, "write")).toBe(25);
  });

  it("a mix's service time is the request-weighted mean of its types' service times", () => {
    expect(mixServiceTimeMs(db, mix(100))).toBe(10);
    expect(mixServiceTimeMs(db, mix(0, 100))).toBe(40);
    // 3 reads for every write: 0.75 × 10 + 0.25 × 40 = 17.5 ms.
    expect(mixServiceTimeMs(db, mix(30, 10))).toBeCloseTo(17.5);
    // An empty mix (nothing at the node) falls back to serviceTimeMs.
    expect(mixServiceTimeMs(db, mix())).toBe(10);
  });

  it("utilization follows the mix: the same rate costs 4× as much as writes", () => {
    const reads = metrics(
      last(dbAlone(), [{ to: "db", rates: { read: 200 } }]),
      "db",
    );
    const writes = metrics(
      last(dbAlone(), [{ to: "db", rates: { write: 200 } }]),
      "db",
    );
    const mixed = metrics(
      last(dbAlone(), [{ to: "db", rates: { read: 150, write: 50 } }]),
      "db",
    );
    // ρ = λ × S / (1000 × c)
    expect(reads.utilization).toBeCloseTo((200 * 10) / 10_000);
    expect(writes.utilization).toBeCloseTo((200 * 40) / 10_000);
    expect(mixed.utilization).toBeCloseTo((200 * 17.5) / 10_000);
    // The service time the node reports is the mix's.
    expect(reads.effectiveServiceMs).toBeCloseTo(10);
    expect(writes.effectiveServiceMs).toBeCloseTo(40);
    expect(mixed.effectiveServiceMs).toBeCloseTo(17.5);
    // An idle-ish node answers in about its mix's service time.
    expect(reads.p50Ms).toBeGreaterThanOrEqual(10);
    expect(writes.p50Ms).toBeGreaterThanOrEqual(40);
    expect(reads.p50Ms).toBeLessThan(writes.p50Ms);
  });

  it("the same 400 req/s is fine read-heavy but saturates the database write-heavy", () => {
    // 90/10: 0.9 × 10 + 0.1 × 40 = 13 ms → ρ = 0.52.
    const readHeavy = run(createSim(dbAlone(), { seed: 1 }), 600, [
      { to: "db", rates: { read: 360, write: 40 } },
    ]).snapshots;
    // 30/70: 0.3 × 10 + 0.7 × 40 = 31 ms → ρ = 1.24.
    const writeHeavy = run(createSim(dbAlone(), { seed: 1 }), 600, [
      { to: "db", rates: { read: 120, write: 280 } },
    ]).snapshots;
    const r = metrics(readHeavy.at(-1)!, "db");
    const w = metrics(writeHeavy.at(-1)!, "db");
    expect(r.utilization).toBeCloseTo(0.52);
    expect(r.errorRate).toBeLessThan(1e-6);
    expect(r.servedRate).toBeCloseTo(400);
    expect(w.utilization).toBeCloseTo(1.24);
    // It serves what its pool can at that mix, 10 × 1000 / 31 ≈ 323 req/s
    // (a little under: the fluid model's busy share stays just below 1),
    // and drops the rest once its queue is full.
    expect(w.servedRate).toBeLessThan(10_000 / 31);
    expect(w.servedRate).toBeGreaterThan(0.97 * (10_000 / 31));
    expect(w.queueDepth).toBeCloseTo(db.queueCapacity, 0);
    expect(w.errorRate).toBeGreaterThan(70);
  });

  it("shifting the mix towards writes slows every request, reads included", () => {
    // One FIFO queue: reads wait behind writes, so a write-heavier mix at
    // the same total rate raises the reads' latency too.
    const p50 = (read: number, write: number) =>
      metrics(last(dbAlone(), [{ to: "db", rates: { read, write } }]), "db")
        .p50Ms;
    expect(p50(150, 50)).toBeGreaterThan(p50(200, 0));
    expect(p50(100, 100)).toBeGreaterThan(p50(150, 50));
  });

  it("weights by what is at the node, so a backlog of writes keeps the service time high", () => {
    // A burst of writes builds a backlog; then only reads arrive. The
    // backlog is still mostly writes, so S stays above the reads' 10 ms
    // until it drains.
    const sim = createSim(dbAlone(), { seed: 1 });
    const burst = run(sim, 20, [{ to: "db", rates: { write: 600 } }]);
    const after = run(burst.sim, 1, [{ to: "db", rates: { read: 50 } }]);
    const m = metrics(after.snapshots[0]!, "db");
    expect(m.effectiveServiceMs).toBeGreaterThan(30);
    const drained = run(after.sim, 600, [{ to: "db", rates: { read: 50 } }]);
    expect(
      metrics(drained.snapshots.at(-1)!, "db").effectiveServiceMs,
    ).toBeCloseTo(10);
  });

  it("rejects a non-positive per-type service time", () => {
    expect(() =>
      validateTopology(dbAlone({ ...db, writeServiceTimeMs: 0 })),
    ).toThrow(/writeServiceTimeMs/);
    expect(() =>
      validateTopology(dbAlone({ ...db, readServiceTimeMs: -1 })),
    ).toThrow(/readServiceTimeMs/);
  });
});

describe("database component defaults from @uptown/content", () => {
  const defaults = componentDefaults.database;
  const spec = componentSpecFromContent(defaults);

  it("is a valid component spec with its own read and write service times", () => {
    expect(spec.id).toBe("database");
    expect(() => validateTopology(dbAlone(spec))).not.toThrow();
    expect(spec.readServiceTimeMs).toBeDefined();
    expect(spec.writeServiceTimeMs).toBeDefined();
    // A write (a pgbench TPC-B transaction) costs more than a read.
    expect(spec.writeServiceTimeMs!).toBeGreaterThan(spec.readServiceTimeMs!);
    expect(spec.writeServiceTimeMs! / spec.readServiceTimeMs!).toBeLessThan(5);
    // Milliseconds, not microseconds or seconds.
    expect(spec.readServiceTimeMs!).toBeGreaterThan(1);
    expect(spec.writeServiceTimeMs!).toBeLessThan(100);
  });

  it("its concurrency is a connection pool: PgBouncer's default 20, under Postgres' 100 connections", () => {
    expect(spec.concurrencyPerInstance).toBe(20);
    expect(defaults.concurrencyPerInstance.source).toMatch(/PgBouncer/);
    expect(defaults.concurrencyPerInstance.source).toMatch(/default_pool_size/);
    expect(defaults.concurrencyPerInstance.source).toMatch(/max_connections/);
    // Clients beyond the pool wait in PgBouncer, up to max_client_conn.
    expect(spec.queueCapacity + spec.concurrencyPerInstance).toBe(100);
    expect(defaults.queueCapacity.source).toMatch(/max_client_conn/);
    expect(defaults.timeoutMs.source).toMatch(/query_wait_timeout/);
  });

  it("derives the measured pgbench throughput from the pool and service times", () => {
    // db.m5.large: 1,969 select-only and 1,249 TPC-B transactions/s.
    const reads =
      (spec.concurrencyPerInstance * 1000) / spec.readServiceTimeMs!;
    const writes =
      (spec.concurrencyPerInstance * 1000) / spec.writeServiceTimeMs!;
    expect(reads).toBeGreaterThan(1_900);
    expect(reads).toBeLessThan(2_050);
    expect(writes).toBeGreaterThan(1_200);
    expect(writes).toBeLessThan(1_300);
  });

  it("supports transactions and joins, with strong consistency", () => {
    expect(spec.capabilities).toEqual({
      supportsTransactions: true,
      supportsJoins: true,
      consistency: "strong",
    });
    // The other components store nothing (server, balancer) or only cache.
    expect(
      componentSpecFromContent(componentDefaults.server).capabilities,
    ).toBeUndefined();
    expect(
      componentSpecFromContent(componentDefaults.cache).capabilities,
    ).toEqual({
      supportsTransactions: false,
      supportsJoins: false,
      consistency: "eventual",
    });
  });
});

describe("connection-pool-limited concurrency", () => {
  const spec = componentSpecFromContent(componentDefaults.database);
  const pool = spec.concurrencyPerInstance;
  const readCapacity = (pool * 1000) / spec.readServiceTimeMs!;

  it("never runs more queries at once than the pool has connections", () => {
    for (const rate of [0.5, 0.9, 1.5].map((x) => x * readCapacity)) {
      const m = metrics(
        last(dbAlone(spec), [{ to: "db", rates: { read: rate } }]),
        "db",
      );
      // Busy connections = served × S / 1000 (Little's law), at most the pool.
      const busy = (m.servedRate * spec.readServiceTimeMs!) / 1000;
      expect(busy).toBeLessThanOrEqual(pool + 1e-6);
    }
  });

  it("past the pool's capacity the rest waits for a connection, then is turned away", () => {
    const over = metrics(
      last(dbAlone(spec), [{ to: "db", rates: { read: 1.2 * readCapacity } }]),
      "db",
    );
    expect(over.servedRate).toBeLessThan(readCapacity);
    expect(over.servedRate).toBeGreaterThan(0.97 * readCapacity);
    // The waiting clients fill PgBouncer's queue; the overflow fails fast.
    expect(over.queueDepth).toBeCloseTo(spec.queueCapacity, 0);
    expect(over.errorRate).toBeGreaterThan(0.2 * readCapacity);
    expect(over.errorRate).toBeLessThan(0.25 * readCapacity);
  });

  it("a bigger pool serves proportionally more, the same pool on more instances too", () => {
    const rate = 1.5 * readCapacity;
    const served = (s: ComponentSpec, instances = 1) =>
      metrics(
        last({ nodes: [node("db", s, instances)], edges: [] }, [
          { to: "db", rates: { read: rate } },
        ]),
        "db",
      ).servedRate;
    const base = served(spec);
    expect(served({ ...spec, concurrencyPerInstance: 2 * pool })).toBeCloseTo(
      Math.min(rate, 2 * base),
      0,
    );
    expect(served(spec, 2)).toBeCloseTo(Math.min(rate, 2 * base), 0);
  });

  it("instance threads do not matter: an app with many threads still queues on a small pool", () => {
    // 200 app threads calling a 20-connection pool: the app's threads are
    // held waiting on the database's queue, not doing more queries at once.
    const app: ComponentSpec = {
      id: "app",
      name: "App",
      concurrencyPerInstance: 200,
      serviceTimeMs: 5,
      costPerInstanceHour: 0.05,
      queueCapacity: 1_000,
      timeoutMs: 30_000,
    };
    const s = last(
      {
        nodes: [node("app", app), node("db", spec)],
        edges: [{ from: "app", to: "db" }],
      },
      [{ to: "app", rates: { read: 0.97 * readCapacity } }],
    );
    const d = metrics(s, "db");
    const a = metrics(s, "app");
    expect(d.utilization).toBeCloseTo(0.97, 1);
    // The database queues (waiting for a connection) and the app's threads
    // wait with it: D is the database's response, well above its 10 ms.
    expect(d.queueDepth).toBeGreaterThan(1);
    expect(a.downstreamMs).toBeCloseTo(d.responseMs, 0);
    expect(a.downstreamMs).toBeGreaterThan(spec.readServiceTimeMs! * 1.2);
  });
});

describe("database as a cache-aside downstream", () => {
  const database = componentSpecFromContent(componentDefaults.database);
  const cache = componentSpecFromContent(componentDefaults.cache);
  const app: ComponentSpec = {
    id: "app",
    name: "App",
    concurrencyPerInstance: 50,
    serviceTimeMs: 20,
    costPerInstanceHour: 0.05,
    queueCapacity: 500,
    timeoutMs: 30_000,
  };
  const topology: Topology = {
    nodes: [node("app", app), node("cache", cache), node("db", database)],
    edges: [
      { from: "app", to: "cache" },
      { from: "cache", to: "db" },
    ],
  };
  const s = last(topology, [{ to: "app", rates: { read: 900, write: 100 } }]);
  const a = metrics(s, "app");
  const c = metrics(s, "cache");
  const d = metrics(s, "db");
  const h = cache.hitRate!;

  it("the database does the work of the misses and every write", () => {
    expect(d.servedRate).toBeCloseTo(900 * (1 - h) + 100, 3);
    expect(c.completedRate).toBeCloseTo(900 * h, 3);
    // Its service time is the mix it sees: the misses and the writes.
    expect(d.effectiveServiceMs).toBeCloseTo(
      (900 * (1 - h) * database.readServiceTimeMs! +
        100 * database.writeServiceTimeMs!) /
        (900 * (1 - h) + 100),
      3,
    );
  });

  it("on a miss the app's thread is held; the cache's slots are not", () => {
    // The cache holds no slots for what it forwards...
    expect(c.downstreamMs).toBe(0);
    expect(c.inCall).toBe(0);
    // ...the app does: its D carries the miss share × R_db (plus the lookup).
    const callingDb = (900 * (1 - h) + 100) / 1000;
    expect(a.downstreamMs).toBeCloseTo(
      cache.serviceTimeMs + callingDb * d.responseMs,
      0,
    );
    expect(a.downstreamMs).toBeGreaterThan(
      callingDb * database.readServiceTimeMs!,
    );
    expect(a.inCall).toBeCloseTo((a.servedRate * a.downstreamMs) / 1000, 3);
    expect(s.totals.errorRate).toBeLessThan(1e-6);
    expect(s.totals.throughput).toBeCloseTo(1000, 3);
  });
});
