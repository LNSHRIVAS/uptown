import cascadeCacheDown from "@uptown/content/scenarios/database-cascade-cache-down.json";
import cascadeCache from "@uptown/content/scenarios/database-cascade-cache.json";
import cascade from "@uptown/content/scenarios/database-cascade.json";
import writeHeavy from "@uptown/content/scenarios/database-write-heavy.json";
import threeServers from "@uptown/content/scenarios/load-balancer-three-servers.json";
import melts from "@uptown/content/scenarios/single-server-melts.json";
import ok from "@uptown/content/scenarios/single-server-ok.json";
import { describe, expect, it } from "vitest";
import { reportHeader, reportRow } from "./report";
import { parseScenario, runScenario, ScenarioError } from "./scenario";
import type { NodeMetrics, Snapshot } from "./types";

function secondsOf(json: unknown): Snapshot[] {
  const seconds: Snapshot[] = [];
  runScenario(parseScenario(json), (s) => seconds.push(s));
  return seconds;
}

describe("parseScenario", () => {
  it("builds the topology from content components and keeps the clients", () => {
    const scenario = parseScenario(ok);
    expect(scenario.durationSeconds).toBe(30);
    expect(scenario.topology.nodes[0]?.spec.id).toBe("server");
    expect(scenario.topology.nodes[0]?.instances).toBe(1);
    expect(scenario.clients[0]?.rate).toEqual({ kind: "constant", rps: 9 });
  });

  it("reads an edge's mode, which defaults to sync", () => {
    const scenario = parseScenario({
      ...ok,
      nodes: [
        { id: "app", component: "server" },
        { id: "worker", component: "server" },
        { id: "db", component: "server" },
      ],
      edges: [
        { from: "app", to: "worker", mode: "async" },
        { from: "app", to: "db" },
      ],
    });
    expect(scenario.topology.edges[0]?.mode).toBe("async");
    expect(scenario.topology.edges[1]?.mode).toBeUndefined();
    expect(() =>
      parseScenario({
        ...ok,
        nodes: [
          { id: "app", component: "server" },
          { id: "db", component: "server" },
        ],
        edges: [{ from: "app", to: "db", mode: "eventually" }],
      }),
    ).toThrow(/mode "eventually"/);
  });

  it("reads edge weights, a node's down flag and its component overrides", () => {
    const scenario = parseScenario({
      ...ok,
      nodes: [
        { id: "lb", component: "load-balancer" },
        { id: "app", component: "server" },
        { id: "spare", component: "server", down: true },
        {
          id: "db",
          component: "server",
          overrides: {
            serviceTimeMs: { value: 50, reason: "a slower query" },
            concurrencyPerInstance: { value: 2, source: "2 vCPUs" },
          },
        },
      ],
      edges: [
        { from: "lb", to: "app", weight: 3 },
        { from: "lb", to: "spare" },
        { from: "app", to: "db" },
      ],
      clients: [{ ...ok.clients[0], to: "lb" }],
    });
    const [lb, app, spare, db] = scenario.topology.nodes;
    expect(lb?.spec.healthChecks).toBe(true);
    expect(spare?.down).toBe(true);
    expect(app?.down).toBeUndefined();
    expect(scenario.topology.edges[0]?.weight).toBe(3);
    expect(scenario.topology.edges[1]?.weight).toBeUndefined();
    // Overrides replace only the numbers they name.
    expect(db?.spec.serviceTimeMs).toBe(50);
    expect(db?.spec.concurrencyPerInstance).toBe(2);
    expect(db?.spec.timeoutMs).toBe(app?.spec.timeoutMs);
    expect(app?.spec.serviceTimeMs).toBe(200);
  });

  it("reads a node's own hit rate, which needs a source or reason", () => {
    const nodes = (hitRate: unknown) => ({
      ...ok,
      nodes: [{ id: "app", component: "cache", hitRate }],
    });
    const scenario = parseScenario(
      nodes({ value: 0.5, reason: "test: a cold cache" }),
    );
    expect(scenario.topology.nodes[0]?.hitRate).toBe(0.5);
    expect(scenario.topology.nodes[0]?.spec.hitRate).toBe(0.93);
    expect(() => parseScenario(nodes({ value: 0.5 }))).toThrow(
      /hitRate needs a "source" or "reason"/,
    );
    expect(() => parseScenario(nodes({ value: 1.2, reason: "test" }))).toThrow(
      /hitRate between 0 and 1/,
    );
  });

  it("rejects an override without a source or reason, or of an unknown number", () => {
    const withOverride = (overrides: object) => () =>
      parseScenario({
        ...ok,
        nodes: [{ id: "app", component: "server", overrides }],
      });
    expect(withOverride({ serviceTimeMs: { value: 50 } })).toThrow(
      /"source" or "reason"/,
    );
    expect(withOverride({ serviceTimeMs: { value: 50, reason: " " } })).toThrow(
      /"source" or "reason"/,
    );
    expect(withOverride({ color: { value: 1, reason: "x" } })).toThrow(
      /color cannot be overridden/,
    );
    expect(withOverride({ serviceTimeMs: { value: -5, reason: "x" } })).toThrow(
      /serviceTimeMs/,
    );
  });

  it("builds a database node with its read and write service times, which a node may override", () => {
    const scenario = parseScenario({
      ...ok,
      nodes: [
        { id: "app", component: "database" },
        {
          id: "db2",
          component: "database",
          overrides: {
            writeServiceTimeMs: { value: 40, reason: "a heavier write" },
          },
        },
      ],
    });
    // The client sends to "app"; here that node is a database.
    const [db, db2] = scenario.topology.nodes;
    expect(db?.spec.id).toBe("database");
    expect(db?.spec.writeServiceTimeMs).toBeGreaterThan(
      db!.spec.readServiceTimeMs!,
    );
    expect(db2?.spec.writeServiceTimeMs).toBe(40);
    expect(db2?.spec.readServiceTimeMs).toBe(db?.spec.readServiceTimeMs);
  });

  it("reads events in time order and checks the nodes they name", () => {
    const scenario = parseScenario({
      ...ok,
      events: [
        { atSeconds: 20, node: "app", down: false },
        { atSeconds: 10, node: "app", down: true, reason: "crash" },
      ],
    });
    expect(scenario.events).toEqual([
      { atSeconds: 10, node: "app", down: true },
      { atSeconds: 20, node: "app", down: false },
    ]);
    expect(() =>
      parseScenario({
        ...ok,
        events: [{ atSeconds: 1, node: "ghost", down: true }],
      }),
    ).toThrow(/unknown node "ghost"/);
    expect(() =>
      parseScenario({
        ...ok,
        events: [{ atSeconds: 1, node: "app", down: "yes" }],
      }),
    ).toThrow(/down must be true or false/);
    expect(() =>
      parseScenario({
        ...ok,
        events: [{ atSeconds: -1, node: "app", down: true }],
      }),
    ).toThrow(/atSeconds/);
  });

  it("applies events during the run", () => {
    const seconds: Snapshot[] = [];
    runScenario(
      parseScenario({
        ...ok,
        durationSeconds: 6,
        events: [
          { atSeconds: 2, node: "app", down: true },
          { atSeconds: 4, node: "app", down: false },
        ],
      }),
      (s) => seconds.push(s),
    );
    const served = seconds.map((s) => s.nodes[0]!.servedRate);
    expect(served[0]).toBeGreaterThan(8);
    expect(served[2]).toBe(0); // second 3: down
    expect(seconds[2]!.totals.errorRate).toBeCloseTo(9, 6);
    expect(served[5]).toBeGreaterThan(8); // back up
  });

  it("names the field to fix in a malformed scenario", () => {
    const bad = (patch: object) => () => parseScenario({ ...ok, ...patch });
    expect(bad({ nodes: "app" })).toThrow(/nodes must be a list/);
    expect(bad({ nodes: [{ id: "app", component: "mainframe" }] })).toThrow(
      /not a known component/,
    );
    expect(bad({ durationSeconds: 0 })).toThrow(ScenarioError);
    expect(
      bad({
        clients: [
          {
            id: "x",
            to: "nowhere",
            rate: ok.clients[0]!.rate,
            mix: { read: 100 },
          },
        ],
      }),
    ).toThrow(/unknown node "nowhere"/);
    expect(
      bad({
        clients: [
          {
            id: "x",
            to: "app",
            rate: { kind: "piecewise" },
            mix: { read: 100 },
          },
        ],
      }),
    ).toThrow(/no points/);
  });
});

describe("runScenario", () => {
  it("reports once per simulated second for the whole duration", () => {
    const seconds = secondsOf(ok);
    expect(seconds).toHaveLength(30);
    expect(seconds.map((s) => s.timeSeconds)).toEqual(
      Array.from({ length: 30 }, (_, i) => i + 1),
    );
  });

  it("single-server-ok: steady 60% load serves everything near the service time", () => {
    const last = secondsOf(ok).at(-1)!;
    expect(last.totals.offeredRate).toBeCloseTo(9);
    expect(last.totals.throughput).toBeCloseTo(9, 3);
    expect(last.totals.errorRate).toBeLessThan(1e-6);
    expect(last.nodes[0]!.utilization).toBeCloseTo(0.6);
    expect(last.totals.p50Ms).toBeLessThan(300);
  });

  it("single-server-melts: as the ramp passes capacity the queue fills and errors rise", () => {
    const seconds = secondsOf(melts);
    const at = (t: number) => seconds[t - 1]!;
    // Below capacity early on: healthy.
    expect(at(10).totals.errorRate).toBeLessThan(1e-6);
    // Past capacity (crossed at 24 s) the queue grows and latency climbs.
    expect(at(50).nodes[0]!.queueDepth).toBeGreaterThan(
      at(30).nodes[0]!.queueDepth,
    );
    expect(at(50).totals.p50Ms).toBeGreaterThan(at(10).totals.p50Ms * 10);
    // At twice capacity, the queue is full and most offered load fails.
    const end = at(120);
    expect(end.nodes[0]!.utilization).toBeCloseTo(2);
    expect(end.nodes[0]!.queueDepth).toBeCloseTo(511, 0);
    // Its 511 / 15 ≈ 34 s FIFO wait is past the 30 s timeout: goodput
    // collapses to ~0 while the server stays busy.
    expect(end.totals.errorFraction).toBeGreaterThan(0.99);
    expect(end.totals.throughput).toBeLessThan(0.15);
  });
});

describe("load-balancer-three-servers", () => {
  const seconds = secondsOf(threeServers);
  const at = (t: number) => seconds[t - 1]!;
  const node = (t: number, id: string): NodeMetrics =>
    at(t).nodes.find((n) => n.nodeId === id)!;
  const apps = ["app1", "app2", "app3"];

  it("spreads 36 req/s evenly: each server at 80%, the balancer barely busy", () => {
    const steady = at(35);
    for (const id of apps) {
      expect(node(35, id).arrivalRate).toBeCloseTo(12, 3);
      expect(node(35, id).utilization).toBeCloseTo(0.8, 3);
    }
    expect(node(35, "lb").utilization).toBeLessThan(0.1);
    expect(steady.totals.throughput).toBeCloseTo(36, 3);
    expect(steady.totals.errorRate).toBeLessThan(1e-6);
    // S = 200 ms plus the M/M/3 wait at 80% (Wq ≈ 220 ms): p50 ≈ 350 ms.
    expect(steady.totals.p50Ms).toBeGreaterThan(300);
    expect(steady.totals.p50Ms).toBeLessThan(400);
    // 3 × $25 dynos + one $0.0225/h balancer.
    expect(steady.totals.costPerMonth).toBeCloseTo(
      3 * 0.034 * 730 + 0.0225 * 730,
      6,
    );
  });

  it("with app3 down the balancer skips it and the other two overload", () => {
    for (const t of [45, 70, 95]) {
      expect(node(t, "app3").down).toBe(true);
      expect(node(t, "app3").arrivalRate).toBe(0);
      expect(node(t, "app1").utilization).toBeGreaterThan(1);
      expect(node(t, "app1").utilization).toBeCloseTo(
        node(t, "app2").utilization,
        9,
      );
    }
    // Queues and latency keep climbing while it is down.
    expect(node(95, "app1").queueDepth).toBeGreaterThan(
      2 * node(60, "app1").queueDepth,
    );
    expect(at(95).totals.p50Ms).toBeGreaterThan(10 * at(35).totals.p50Ms);
    expect(at(95).totals.throughput).toBeLessThan(30.5);
    // The backlog waits at the two servers, whose waits now reach ~13 s:
    // the slowest few percent pass their 30 s timeout and fail.
    expect(at(95).totals.errorFraction).toBeGreaterThan(0.01);
    expect(at(95).totals.errorFraction).toBeLessThan(0.15);
  });

  it("requests queue at the app servers, not inside the balancer", () => {
    // After 60 s at 120% the two servers hold the backlog, ~6 req/s × 60 s
    // split between them. The balancer only holds a connection per request
    // in flight; it has no queue and is nowhere near its connection limit.
    for (const id of ["app1", "app2"]) {
      expect(node(99, id).queueDepth).toBeGreaterThan(150);
    }
    const lb = node(99, "lb");
    expect(lb.queueDepth).toBeLessThan(1);
    expect(lb.inCall).toBeGreaterThan(300);
    expect(lb.utilization).toBeLessThan(0.05);
    expect(lb.responseMs).toBeGreaterThan(10 * node(35, "lb").responseMs);
    for (const s of seconds) {
      const balancer = s.nodes.find((n) => n.nodeId === "lb")!;
      expect(balancer.queueDepth).toBeLessThan(1);
    }
  });

  it("after app3 comes back, the backlog drains and the system returns to steady state", () => {
    expect(node(101, "app3").down).toBe(false);
    expect(node(101, "app3").arrivalRate).toBeGreaterThan(10);
    // Draining: more completes than arrives.
    expect(at(110).totals.throughput).toBeGreaterThan(40);
    const end = at(200);
    for (const id of apps) {
      expect(node(200, id).utilization).toBeCloseTo(0.8, 3);
    }
    expect(end.totals.throughput).toBeCloseTo(36, 3);
    expect(end.totals.p50Ms).toBeCloseTo(at(35).totals.p50Ms, 0);
  });
});

describe("database-cascade", () => {
  const seconds = secondsOf(cascade);
  const at = (t: number) => seconds[t - 1]!;
  const node = (t: number, id: string, s = seconds): NodeMetrics =>
    s[t - 1]!.nodes.find((n) => n.nodeId === id)!;
  const apps = ["app1", "app2", "app3"];

  it("uses the real database component, with no stand-in overrides", () => {
    const db = cascade.nodes.find((n) => n.id === "db")!;
    expect(db).toEqual({ id: "db", component: "database" });
    const scenario = parseScenario(cascade);
    const spec = scenario.topology.nodes.find((n) => n.id === "db")!.spec;
    expect(spec.id).toBe("database");
    expect(spec.concurrencyPerInstance).toBe(20);
  });

  it("is healthy at low traffic: the database answers in about its bare service time", () => {
    expect(at(20).totals.errorRate).toBeLessThan(1e-6);
    expect(node(20, "app1").utilization).toBeLessThan(0.6);
    expect(node(20, "db").utilization).toBeLessThan(0.6);
    // 0.9 × 10.2 + 0.1 × 16 ≈ 10.8 ms: the mix's service time.
    expect(node(20, "db").effectiveServiceMs).toBeCloseTo(10.78, 1);
    expect(node(20, "db").responseMs).toBeLessThan(11.5);
  });

  it("near its pool's limit the database slows, and the app servers saturate on its wait", () => {
    const end = at(170);
    const db = node(170, "db");
    expect(db.utilization).toBeGreaterThan(0.95);
    expect(db.utilization).toBeLessThan(1);
    // Requests wait for one of PgBouncer's 20 connections.
    expect(db.queueDepth).toBeGreaterThan(10);
    expect(db.responseMs).toBeGreaterThan(2 * node(20, "db").responseMs);
    for (const id of apps) {
      expect(node(170, id).utilization).toBeGreaterThan(1);
      expect(node(170, id).queueDepth).toBeGreaterThan(500);
    }
    // Throughput tops out near 1,800 req/s, below both the servers' own
    // 2,025 and the ~1,920 the database's bare 10.8 ms would allow: its
    // queueing delay costs the rest.
    const peak = Math.max(...seconds.map((s) => s.totals.throughput));
    expect(peak).toBeGreaterThan(1_780);
    expect(peak).toBeLessThan(1_820);
    expect(end.totals.offeredRate).toBeCloseTo(1_850, 6);
    expect(end.totals.errorRate).toBeGreaterThan(40);
  });

  it("the errors show at the app servers, not at the database or the balancer", () => {
    for (const s of seconds) {
      const lb = s.nodes.find((n) => n.nodeId === "lb")!;
      const db = s.nodes.find((n) => n.nodeId === "db")!;
      expect(lb.utilization).toBeLessThan(0.05);
      expect(lb.queueDepth).toBeLessThan(1);
      expect(lb.errorRate).toBeLessThan(1e-6);
      expect(db.errorRate).toBeLessThan(1e-6);
    }
    const errorsAtApps = apps.reduce(
      (sum, id) => sum + node(170, id).errorRate,
      0,
    );
    expect(errorsAtApps).toBeCloseTo(at(170).totals.errorRate, 6);
    // Past saturation the backlog keeps building at the servers.
    expect(node(140, "app1").queueDepth).toBeGreaterThan(
      node(120, "app1").queueDepth + 200,
    );
  });

  it("each server thread is held for its own 200 ms plus the database's response", () => {
    const app = node(170, "app1");
    const db = node(170, "db");
    expect(app.downstreamMs).toBeCloseTo(db.responseMs, 0);
    expect(app.effectiveServiceMs).toBeCloseTo(200 + db.responseMs, 0);
    expect(app.effectiveServiceMs).toBeGreaterThan(220);
  });

  it("with a faster database the same servers carry all 1,850 req/s", () => {
    const fast = secondsOf({
      ...cascade,
      nodes: cascade.nodes.map((n) =>
        n.id === "db"
          ? {
              ...n,
              overrides: {
                readServiceTimeMs: {
                  value: 2,
                  reason: "test: a fast database",
                },
                writeServiceTimeMs: {
                  value: 3,
                  reason: "test: a fast database",
                },
              },
            }
          : n,
      ),
    });
    const end = fast.at(-10)!;
    expect(end.totals.throughput).toBeCloseTo(1_850, 1);
    expect(end.totals.errorRate).toBeLessThan(1e-6);
    expect(node(170, "app1", fast).utilization).toBeLessThan(0.95);
  });
});

describe("database-cascade-cache: the same setup with a cache in front of the database", () => {
  const before = secondsOf(cascade);
  const after = secondsOf(cascadeCache);
  const node = (s: Snapshot[], t: number, id: string): NodeMetrics =>
    s[t - 1]!.nodes.find((n) => n.nodeId === id)!;
  const apps = ["app1", "app2", "app3"];
  // Reads 90%, hit rate 0.93: the database sees 0.9 × 0.07 + 0.1 of the traffic.
  const missShare = 0.9 * (1 - 0.93) + 0.1;

  it("is the before run plus a cache: same clients, same database, apps call the cache", () => {
    expect(cascadeCache.clients).toEqual(cascade.clients);
    expect(cascadeCache.nodes.find((n) => n.id === "db")).toEqual(
      cascade.nodes.find((n) => n.id === "db"),
    );
    const scenario = parseScenario(cascadeCache);
    for (const id of apps) {
      expect(scenario.topology.edges).toContainEqual({ from: id, to: "cache" });
      expect(scenario.topology.edges).not.toContainEqual({
        from: id,
        to: "db",
      });
    }
    expect(scenario.topology.edges).toContainEqual({ from: "cache", to: "db" });
  });

  it("serves the whole peak without errors, where the before run melts", () => {
    const end = after.at(-1)!;
    expect(end.totals.throughput).toBeCloseTo(1_850, 1);
    for (const s of after) expect(s.totals.errorRate).toBeLessThan(1e-6);
    expect(before.at(-1)!.totals.throughput).toBeLessThan(1_820);
    expect(before.at(-1)!.totals.errorRate).toBeGreaterThan(40);
  });

  it("keeps the app queues near empty", () => {
    for (const s of after) {
      for (const id of apps) {
        expect(s.nodes.find((n) => n.nodeId === id)!.queueDepth).toBeLessThan(
          10,
        );
      }
    }
    expect(node(before, 180, "app1").queueDepth).toBeGreaterThan(500);
  });

  it("the database sees only the misses and the writes, a write-heavier mix", () => {
    const db = node(after, 20, "db");
    expect(db.arrivalRate).toBeCloseTo(
      missShare * after[19]!.totals.offeredRate,
      0, // within a tick's worth of the ramp
    );
    // Its service time follows that mix: 0.063 reads at 10.2 ms and 0.1
    // writes at 16 ms, ≈ 13.8 ms, above the 10.8 ms of the full mix.
    const s = (0.9 * 0.07 * 10.2 + 0.1 * 16) / missShare;
    expect(db.effectiveServiceMs).toBeCloseTo(s, 1);
    expect(db.effectiveServiceMs).toBeGreaterThan(
      node(before, 20, "db").effectiveServiceMs,
    );
    const peak = (x: Snapshot[]) =>
      Math.max(
        ...x.map((y) => y.nodes.find((n) => n.nodeId === "db")!.utilization),
      );
    expect(peak(after)).toBeLessThan(0.25);
    expect(peak(before)).toBeGreaterThan(0.95);
  });

  it("cuts each app thread's time: hits answer in the cache's 0.7 ms", () => {
    const cache = node(after, 170, "cache");
    const db = node(after, 170, "db");
    expect(cache.completedRate).toBeCloseTo(0.9 * 0.93 * 1_850, 1);
    // R_cache = 0.7 ms + the misses' share of the database's response.
    expect(cache.responseMs).toBeCloseTo(0.7 + missShare * db.responseMs, 1);
    expect(cache.responseMs).toBeLessThan(5);
    // Cache-aside: the apps wait on the database, the cache only looks up.
    expect(cache.downstreamMs).toBe(0);
    expect(cache.inCall).toBe(0);
    for (const id of apps) {
      expect(node(after, 170, id).downstreamMs).toBeCloseTo(
        cache.responseMs,
        1,
      );
      expect(node(after, 170, id).effectiveServiceMs).toBeLessThan(205);
      expect(node(before, 170, id).effectiveServiceMs).toBeGreaterThan(220);
    }
  });
});

describe("database-cascade-cache-down", () => {
  const seconds = secondsOf(cascadeCacheDown);
  const node = (t: number, id: string): NodeMetrics =>
    seconds[t - 1]!.nodes.find((n) => n.nodeId === id)!;

  it("with the cache down every read goes to the database and the app servers saturate", () => {
    expect(node(129, "db").arrivalRate).toBeLessThan(0.17 * 1_850);
    expect(node(140, "cache").down).toBe(true);
    expect(node(140, "cache").errorRate).toBe(0);
    // The bypassed cache hands everything that reaches it to the database.
    expect(node(140, "db").arrivalRate).toBeCloseTo(
      node(140, "cache").arrivalRate,
      6,
    );
    expect(node(140, "cache").completedRate).toBe(0);
    expect(node(140, "db").utilization).toBeGreaterThan(0.95);
    expect(node(140, "app1").effectiveServiceMs).toBeGreaterThan(220);
    expect(node(159, "app1").queueDepth).toBeGreaterThan(
      node(130, "app1").queueDepth + 300,
    );
    expect(seconds[159]!.totals.errorRate).toBeGreaterThan(10);
  });

  it("when the cache returns the servers drain the backlog with no errors", () => {
    expect(node(162, "cache").down).toBe(false);
    expect(seconds[161]!.totals.throughput).toBeGreaterThan(1_950);
    for (const s of seconds.slice(162))
      expect(s.totals.errorRate).toBeLessThan(1e-6);
    expect(node(180, "app1").queueDepth).toBeLessThan(10);
  });
});

describe("database-write-heavy: payday writes swamp one database", () => {
  const seconds = secondsOf(writeHeavy);
  const node = (t: number, id: string, s = seconds): NodeMetrics =>
    s[t - 1]!.nodes.find((n) => n.nodeId === id)!;
  const S = { read: 10.2, write: 16 }; // components/database.json
  const mixS = (reads: number, writes: number) =>
    (reads * S.read + writes * S.write) / (reads + writes);

  it("runs on one database instance", () => {
    const dbs = parseScenario(writeHeavy).topology.nodes.filter(
      (n) => n.spec.id === "database",
    );
    expect(dbs).toHaveLength(1);
    expect(dbs[0]!.instances).toBe(1);
  });

  it("starts healthy, and the database's service time rises as the mix shifts to writes", () => {
    expect(seconds[9]!.totals.errorRate).toBeLessThan(1e-6);
    // 500 reads and ~190 writes/s at 10 s; 500 and 1,200 at the peak.
    expect(node(10, "db").effectiveServiceMs).toBeCloseTo(
      mixS(500, 100 + (1_100 * 10) / 120),
      0,
    );
    expect(node(170, "db").effectiveServiceMs).toBeCloseTo(mixS(500, 1_200), 1);
    expect(node(170, "db").effectiveServiceMs).toBeGreaterThan(
      node(10, "db").effectiveServiceMs + 2,
    );
  });

  it("the database saturates and turns requests away; the app servers and balancer do not", () => {
    const db = node(170, "db");
    expect(db.utilization).toBeGreaterThan(1.1);
    expect(db.queueDepth).toBeCloseTo(80, 0); // PgBouncer's waiting clients
    expect(db.errorRate).toBeGreaterThan(250);
    // It still commits what its pool can at this mix: 20 × 1000 / 14.3 ms.
    expect(db.servedRate).toBeLessThan(20_000 / mixS(500, 1_200));
    expect(db.servedRate).toBeGreaterThan(0.97 * (20_000 / mixS(500, 1_200)));
    const end = seconds.at(-1)!;
    expect(db.errorRate).toBeCloseTo(end.totals.errorRate, 6);
    for (const id of ["app1", "app2"]) {
      expect(node(170, id).utilization).toBeLessThan(0.95);
      expect(node(170, id).errorRate).toBeLessThan(1e-6);
    }
    expect(node(170, "lb").utilization).toBeLessThan(0.05);
    // Before the deposits fill the pool, nothing fails.
    for (const s of seconds.slice(0, 85))
      expect(s.totals.errorRate).toBeLessThan(1e-6);
  });

  it("the write path is the bottleneck: the same load as reads alone is fine", () => {
    const asReads = secondsOf({
      ...writeHeavy,
      clients: writeHeavy.clients.map((c) => ({ ...c, mix: { read: 100 } })),
    });
    const end = asReads.at(-1)!;
    expect(end.totals.offeredRate).toBeCloseTo(1_700, 6);
    expect(end.totals.throughput).toBeCloseTo(1_700, 1);
    for (const s of asReads) expect(s.totals.errorRate).toBeLessThan(1e-6);
    expect(node(170, "db", asReads).utilization).toBeCloseTo(
      (1_700 * S.read) / 20_000,
      2,
    );
  });
});

describe("report table", () => {
  it("has a header naming each node and one aligned row per snapshot", () => {
    const scenario = parseScenario(ok);
    const header = reportHeader(scenario.topology).split("\n");
    expect(header).toHaveLength(2);
    expect(header[0]).toContain("app");
    expect(header[1]).toContain("p99 ms");
    const row = reportRow(secondsOf(ok).at(-1)!);
    expect(row.length).toBe(header[1]!.length);
    expect(row).toContain("60%");
  });

  it("shows a dash for latency when nothing completed", () => {
    const quiet = parseScenario({
      ...ok,
      clients: [{ ...ok.clients[0], rate: { kind: "constant", rps: 0 } }],
    });
    const rows: string[] = [];
    runScenario({ ...quiet, durationSeconds: 1 }, (s) =>
      rows.push(reportRow(s)),
    );
    expect(rows[0]).toContain("—");
  });

  it("shows a down node as down", () => {
    const rows: string[] = [];
    runScenario(
      parseScenario({
        ...ok,
        durationSeconds: 1,
        nodes: [{ id: "app", component: "server", down: true }],
      }),
      (s) => rows.push(reportRow(s)),
    );
    expect(rows[0]).toMatch(/down\s+—$/);
  });
});
