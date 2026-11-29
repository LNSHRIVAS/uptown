// Query profiles: what a request costs a database depends on the queries it
// runs (a primary-key lookup, an index range scan, an aggregate report, an
// unindexed scan, a write transaction), not only on its type. The time one
// query holds one of the database's parallel servers (a vCPU) is separate
// from the pool, which only limits how many are let in.

import { componentDefaults, queryProfileDefaults } from "@uptown/content";
import { describe, expect, it } from "vitest";
import { componentSpecFromContent, queryProfileFromContent } from "./content";
import { createSim, run, setNodeIndexed } from "./engine";
import { mixServiceTimeMs, serversOf, serviceTimeFor } from "./service";
import { validateTopology } from "./topology";
import type {
  ComponentSpec,
  NodeInstance,
  NodeMetrics,
  QueryProfile,
  Snapshot,
  Topology,
  Traffic,
} from "./types";

const database = componentSpecFromContent(componentDefaults.database);
const profile = (id: string): QueryProfile => queryProfileFromContent(id);
const pk = profile("pk-lookup");
const write = profile("write-transaction");
const range = profile("indexed-range");
const report = profile("aggregate-report");
const scan = profile("unindexed-scan");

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

const dbNode = (extra: Partial<NodeInstance> = {}): NodeInstance => ({
  id: "db",
  spec: database,
  instances: 1,
  ...extra,
});

const alone = (node: NodeInstance = dbNode()): Topology => ({
  nodes: [node],
  edges: [],
});

// A town app server, as in components/server.json: 3 Puma threads, 200 ms.
const server = componentSpecFromContent(componentDefaults.server);

describe("query profiles in @uptown/content", () => {
  it("each profile has a positive time with a source", () => {
    const ids = Object.keys(queryProfileDefaults);
    expect(ids).toEqual(
      expect.arrayContaining([
        "pk-lookup",
        "indexed-range",
        "aggregate-report",
        "unindexed-scan",
        "write-transaction",
      ]),
    );
    for (const [id, p] of Object.entries(queryProfileDefaults)) {
      expect(p.id).toBe(id);
      expect(p.serviceTimeMs.value).toBeGreaterThan(0);
      expect(p.serviceTimeMs.source.length, id).toBeGreaterThan(40);
    }
  });

  it("orders the profiles by cost: lookup < range < report < unindexed scan", () => {
    expect(pk.serviceTimeMs).toBeLessThan(range.serviceTimeMs);
    expect(range.serviceTimeMs).toBeLessThan(report.serviceTimeMs);
    expect(report.serviceTimeMs).toBeLessThan(scan.serviceTimeMs);
    // A write commits more than a lookup reads, but is still small.
    expect(write.serviceTimeMs).toBeGreaterThan(pk.serviceTimeMs);
    expect(write.serviceTimeMs).toBeLessThan(2 * pk.serviceTimeMs);
    // An unindexed scan of a big table is two orders of magnitude slower.
    expect(scan.serviceTimeMs / pk.serviceTimeMs).toBeGreaterThan(50);
  });

  it("an unindexed scan becomes an indexed range with its index; the others stay", () => {
    expect(scan.indexed?.id).toBe("indexed-range");
    expect(scan.indexed!.serviceTimeMs).toBeLessThan(scan.serviceTimeMs / 20);
    expect(pk.indexed).toBeUndefined();
    expect(report.indexed).toBeUndefined();
    expect(() => queryProfileFromContent("no-such-query")).toThrow(
      /no-such-query/,
    );
  });

  it("the database's requests default to one lookup per read and one transaction per write", () => {
    expect(database.queries?.read).toEqual([{ profile: pk, count: 1 }]);
    expect(database.queries?.write).toEqual([{ profile: write, count: 1 }]);
    expect(database.serviceTimeMs).toBe(pk.serviceTimeMs);
  });
});

describe("per-query time apart from parallelism and pool", () => {
  it("parallelism is the vCPUs and the pool is PgBouncer's, an admission limit", () => {
    expect(database.concurrencyPerInstance).toBe(2);
    expect(componentDefaults.database.concurrencyPerInstance.source).toMatch(
      /vCPU/,
    );
    expect(database.poolSize).toBe(20);
    expect(componentDefaults.database.poolSize?.source).toMatch(
      /default_pool_size/,
    );
    // Clients beyond those running wait, up to PgBouncer's max_client_conn.
    expect(database.queueCapacity + database.concurrencyPerInstance).toBe(100);
    expect(componentDefaults.database.queueCapacity.source).toMatch(
      /max_client_conn/,
    );
  });

  it("a primary-key lookup on an idle database takes about 1 ms", () => {
    const m = metrics(last(alone(), [{ to: "db", rates: { read: 1 } }]), "db");
    expect(m.p50Ms).toBeGreaterThan(0.9);
    expect(m.p50Ms).toBeLessThan(1.1);
    expect(m.p99Ms).toBeLessThan(1.2);
    expect(m.responseMs).toBeCloseTo(pk.serviceTimeMs, 2);
  });

  it("the derived capacity is the pgbench benchmark: 1,969 lookups/s, 1,249 transactions/s", () => {
    const servers = serversOf(dbNode());
    expect(servers).toBe(2);
    const lookups = (servers * 1000) / serviceTimeFor(dbNode(), "read");
    const writes = (servers * 1000) / serviceTimeFor(dbNode(), "write");
    expect(lookups / 1_969.344251).toBeCloseTo(1, 2);
    expect(writes / 1_249.096708).toBeCloseTo(1, 2);
    // And the simulation serves that much: offered 20% more, it serves
    // (just under) the benchmark and turns the rest away.
    const over = metrics(
      last(alone(), [{ to: "db", rates: { read: 1.2 * 1_969 } }]),
      "db",
    );
    expect(over.servedRate).toBeGreaterThan(0.97 * 1_969);
    expect(over.servedRate).toBeLessThan(1_969 * 1.01);
    expect(over.errorRate).toBeGreaterThan(0.15 * 1_969);
  });

  it("the servers are min(parallelism, pool): a small pool starves the vCPUs, a big one adds nothing", () => {
    const withPool = (poolSize: number) =>
      dbNode({ spec: { ...database, poolSize } });
    expect(serversOf(withPool(20))).toBe(2);
    expect(serversOf(withPool(50))).toBe(2);
    expect(serversOf(withPool(1))).toBe(1);
    expect(serversOf(dbNode({ instances: 3 }))).toBe(6);
    expect(
      serversOf(dbNode({ spec: { ...database, poolSize: undefined } })),
    ).toBe(2);
    const served = (node: NodeInstance) =>
      metrics(last(alone(node), [{ to: "db", rates: { read: 3_000 } }]), "db")
        .servedRate;
    const full = served(withPool(20));
    expect(served(withPool(50))).toBeCloseTo(full, 0);
    expect(served(withPool(1))).toBeCloseTo(full / 2, -1);
  });

  it("rejects a pool that is not a positive whole number", () => {
    for (const poolSize of [0, -1, 2.5]) {
      expect(() =>
        validateTopology(alone(dbNode({ spec: { ...database, poolSize } }))),
      ).toThrow(/poolSize/);
    }
  });
});

describe("profile mix weighting", () => {
  // A bakery's reads: 60% are a menu item (one lookup), 40% the order
  // history page, which runs its query twice (the page and a count), so
  // 0.6 lookups and 0.8 scans per read on average.
  const bakery = dbNode({
    queries: {
      read: [
        { profile: pk, count: 0.6 },
        { profile: scan, count: 0.8 },
      ],
    },
  });

  it("a type's service time is the sum of its queries, each count × its profile's time", () => {
    expect(serviceTimeFor(bakery, "read")).toBeCloseTo(
      0.6 * pk.serviceTimeMs + 0.8 * scan.serviceTimeMs,
      9,
    );
    // Several queries per request add up: a deposit that also runs a report.
    const deposit = dbNode({
      queries: {
        write: [
          { profile: write, count: 1 },
          { profile: report, count: 1 },
        ],
      },
    });
    expect(serviceTimeFor(deposit, "write")).toBeCloseTo(
      write.serviceTimeMs + report.serviceTimeMs,
      9,
    );
  });

  it("a node's queries replace its component's for the types it names only", () => {
    expect(serviceTimeFor(bakery, "write")).toBe(write.serviceTimeMs);
    // A type with no queries anywhere takes the spec's serviceTimeMs.
    expect(serviceTimeFor(bakery, "static")).toBe(database.serviceTimeMs);
    const plain: ComponentSpec = { ...database, queries: undefined };
    expect(serviceTimeFor(dbNode({ spec: plain }), "write")).toBe(
      plain.serviceTimeMs,
    );
  });

  it("the node's S then weights the types by the requests at it", () => {
    const sRead = serviceTimeFor(bakery, "read");
    const sWrite = serviceTimeFor(bakery, "write");
    expect(
      mixServiceTimeMs(bakery, { read: 30, write: 10, static: 0 }),
    ).toBeCloseTo(0.75 * sRead + 0.25 * sWrite, 9);
    // Nothing at the node: the spec's serviceTimeMs.
    expect(mixServiceTimeMs(bakery, { read: 0, write: 0, static: 0 })).toBe(
      database.serviceTimeMs,
    );
  });

  it("utilization and latency follow the profiles: the same 10 reads/s, light or heavy", () => {
    const light = metrics(
      last(alone(), [{ to: "db", rates: { read: 10 } }]),
      "db",
    );
    const heavy = metrics(
      last(alone(bakery), [{ to: "db", rates: { read: 10 } }]),
      "db",
    );
    const sHeavy = serviceTimeFor(bakery, "read");
    // ρ = λ × S / (1000 × c)
    expect(light.utilization).toBeCloseTo((10 * pk.serviceTimeMs) / 2_000, 6);
    expect(heavy.utilization).toBeCloseTo((10 * sHeavy) / 2_000, 6);
    expect(heavy.effectiveServiceMs).toBeCloseTo(sHeavy, 6);
    expect(heavy.p50Ms!).toBeGreaterThan(50 * light.p50Ms!);
  });

  it("rejects a negative or non-finite count, and a type whose queries take no time", () => {
    const bad = (count: number) =>
      alone(dbNode({ queries: { read: [{ profile: pk, count }] } }));
    expect(() => validateTopology(bad(-1))).toThrow(/count/);
    expect(() => validateTopology(bad(Number.NaN))).toThrow(/count/);
    expect(() => validateTopology(bad(0))).toThrow(/read/);
    expect(() =>
      validateTopology(
        alone(
          dbNode({
            queries: {
              read: [{ profile: { ...pk, serviceTimeMs: 0 }, count: 1 }],
            },
          }),
        ),
      ),
    ).toThrow(/serviceTimeMs/);
  });
});

describe("the index setting", () => {
  const orderHistory = (indexed: boolean) =>
    dbNode({
      queries: {
        read: [
          { profile: pk, count: 0.6 },
          { profile: scan, count: 0.8 },
        ],
      },
      indexed,
    });

  it("runs every query with an indexed version as that one; the rest are unchanged", () => {
    expect(serviceTimeFor(orderHistory(true), "read")).toBeCloseTo(
      0.6 * pk.serviceTimeMs + 0.8 * range.serviceTimeMs,
      9,
    );
    expect(serviceTimeFor(orderHistory(true), "write")).toBe(
      write.serviceTimeMs,
    );
    // An index on a database without unindexed queries changes nothing.
    expect(serviceTimeFor(dbNode({ indexed: true }), "read")).toBe(
      pk.serviceTimeMs,
    );
  });

  // The bakery: one app node of 4 servers (60 req/s alone) calls the
  // database on every request, 30 reads/s and 5 writes/s.
  const bakery = (indexed: boolean): Topology => ({
    nodes: [{ id: "app", spec: server, instances: 4 }, orderHistory(indexed)],
    edges: [{ from: "app", to: "db" }],
  });
  const load: Traffic = [{ to: "app", rates: { read: 30, write: 5 } }];

  it("the same load melts the database without the index and is calm with it", () => {
    const without = last(bakery(false), load, 1_200);
    const withIndex = last(bakery(true), load, 1_200);
    const dbOff = metrics(without, "db");
    const dbOn = metrics(withIndex, "db");
    // Without: the scans would need more vCPU time than there is (ρ ≈ 1.2
    // at the offered load). The app's threads wait on the slow database,
    // so the app saturates and sheds load first: the database stays busy
    // and slow, and a fifth of the requests fail.
    expect(
      (30 * serviceTimeFor(orderHistory(false), "read") +
        5 * write.serviceTimeMs) /
        2_000,
    ).toBeGreaterThan(1.1);
    expect(dbOff.utilization).toBeGreaterThan(0.8);
    expect(dbOff.responseMs).toBeGreaterThan(100);
    expect(without.totals.errorFraction).toBeGreaterThan(0.2);
    // With: the database idles near its bare query times...
    expect(dbOn.utilization).toBeLessThan(0.1);
    expect(dbOn.responseMs).toBeLessThan(3);
    // ...and everything is served.
    expect(withIndex.totals.errorRate).toBeLessThan(1e-6);
    expect(withIndex.totals.throughput).toBeCloseTo(35, 3);
    expect(metrics(withIndex, "app").utilization).toBeLessThan(0.7);
  });

  it("adding the index during a run drains the backlog and stops the errors", () => {
    const melting = run(createSim(bakery(false), { seed: 1 }), 600, load);
    expect(melting.snapshots.at(-1)!.totals.errorRate).toBeGreaterThan(1);
    const fixed = run(setNodeIndexed(melting.sim, "db", true), 600, load);
    const end = fixed.snapshots.at(-1)!;
    expect(end.totals.errorRate).toBeLessThan(1e-6);
    expect(end.totals.throughput).toBeCloseTo(35, 3);
    expect(metrics(end, "db").queueDepth).toBeLessThan(0.1);
    expect(metrics(end, "app").queueDepth).toBeLessThan(1);
    // The old sim is unchanged, and an unknown node is an error.
    expect(melting.sim.topology.nodes[1]!.indexed).toBe(false);
    expect(() => setNodeIndexed(melting.sim, "nope", true)).toThrow(/nope/);
  });
});
