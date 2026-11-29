import cascadeCacheDown from "@uptown/content/scenarios/database-cascade-cache-down.json";
import cascadeCache from "@uptown/content/scenarios/database-cascade-cache.json";
import cascade from "@uptown/content/scenarios/database-cascade.json";
import writeHeavy from "@uptown/content/scenarios/database-write-heavy.json";
import threeServers from "@uptown/content/scenarios/load-balancer-three-servers.json";
import melts from "@uptown/content/scenarios/single-server-melts.json";
import missingIndex from "@uptown/content/scenarios/missing-index.json";
import ok from "@uptown/content/scenarios/single-server-ok.json";
import { describe, expect, it } from "vitest";
import { queryProfileFromContent } from "./content";
import { reportHeader, reportRow } from "./report";
import { parseScenario, runScenario, ScenarioError } from "./scenario";
import { serviceTimeFor } from "./service";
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

  it("reads each node's optional position for the view, and the sim ignores it", () => {
    const placed = parseScenario({
      ...ok,
      nodes: [
        { id: "app", component: "server", position: { x: 2, y: 0.5 } },
        { id: "spare", component: "server" },
      ],
      clients: [{ ...ok.clients[0], to: "app" }],
    });
    expect(placed.positions).toEqual({ app: { x: 2, y: 0.5 } });
    const plain = parseScenario({
      ...ok,
      nodes: [
        { id: "app", component: "server" },
        { id: "spare", component: "server" },
      ],
      clients: [{ ...ok.clients[0], to: "app" }],
    });
    expect(plain.positions).toEqual({});
    expect(placed.topology).toEqual(plain.topology);
  });

  it("rejects a position without finite x and y", () => {
    const at = (position: unknown) => () =>
      parseScenario({
        ...ok,
        nodes: [{ id: "app", component: "server", position }],
      });
    expect(at({ x: 1 })).toThrow(/nodes\[0\]\.position\.y must be a number/);
    expect(at([1, 2])).toThrow(/nodes\[0\]\.position must be an object/);
    expect(at({ x: 1, y: Infinity })).toThrow(/finite/);
  });

  it("reads a node's dropStaleRequests, which defaults to the component's (off)", () => {
    const scenario = parseScenario({
      ...ok,
      nodes: [
        { id: "app", component: "server", dropStaleRequests: true },
        { id: "app2", component: "server" },
      ],
      clients: [{ ...ok.clients[0], to: "app" }],
    });
    expect(scenario.topology.nodes[0]?.spec.dropStaleRequests).toBe(true);
    expect(scenario.topology.nodes[1]?.spec.dropStaleRequests).toBe(false);
    expect(() =>
      parseScenario({
        ...ok,
        nodes: [{ id: "app", component: "server", dropStaleRequests: "yes" }],
      }),
    ).toThrow(ScenarioError);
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

  it("builds a database node whose requests run its queries, which a node may replace per type", () => {
    const scenario = parseScenario({
      ...ok,
      nodes: [
        { id: "app", component: "database" },
        {
          id: "db2",
          component: "database",
          queries: {
            read: {
              counts: { "pk-lookup": 0.6, "unindexed-scan": 0.8 },
              reason: "40% of reads are the order history page, two scans each",
            },
          },
          indexed: false,
          overrides: { poolSize: { value: 5, reason: "a small pool" } },
        },
      ],
    });
    // The client sends to "app"; here that node is a database.
    const [db, db2] = scenario.topology.nodes;
    expect(db?.spec.id).toBe("database");
    expect(serviceTimeFor(db!, "write")).toBeGreaterThan(
      serviceTimeFor(db!, "read"),
    );
    expect(db2?.queries?.read?.map((q) => [q.profile.id, q.count])).toEqual([
      ["pk-lookup", 0.6],
      ["unindexed-scan", 0.8],
    ]);
    expect(serviceTimeFor(db2!, "read")).toBeGreaterThan(
      50 * serviceTimeFor(db!, "read"),
    );
    // Types it does not name keep the component's queries.
    expect(serviceTimeFor(db2!, "write")).toBe(serviceTimeFor(db!, "write"));
    expect(db2?.indexed).toBe(false);
    expect(db2?.spec.poolSize).toBe(5);
    expect(db?.indexed).toBeUndefined();
  });

  it("rejects queries without a reason, of an unknown profile or request type", () => {
    const withQueries = (queries: unknown) => () =>
      parseScenario({
        ...ok,
        nodes: [{ id: "app", component: "database", queries }],
      });
    expect(withQueries({ read: { counts: { "pk-lookup": 1 } } })).toThrow(
      /nodes\[0\]\.queries\.read needs a "source" or "reason"/,
    );
    expect(
      withQueries({ read: { counts: { "full-scan": 1 }, reason: "x" } }),
    ).toThrow(/Unknown query profile "full-scan"/);
    expect(
      withQueries({ fetch: { counts: { "pk-lookup": 1 }, reason: "x" } }),
    ).toThrow(/queries\.fetch is not a request type/);
    expect(
      withQueries({ read: { counts: { "pk-lookup": "one" }, reason: "x" } }),
    ).toThrow(/counts\.pk-lookup must be a number/);
    expect(() =>
      parseScenario({
        ...ok,
        nodes: [{ id: "app", component: "database", indexed: "yes" }],
      }),
    ).toThrow(/indexed must be true or false/);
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

  it("reads index events, which set exactly one of down and indexed", () => {
    const scenario = parseScenario({
      ...ok,
      events: [{ atSeconds: 5, node: "app", indexed: true }],
    });
    expect(scenario.events).toEqual([
      { atSeconds: 5, node: "app", indexed: true },
    ]);
    for (const event of [
      { atSeconds: 1, node: "app" },
      { atSeconds: 1, node: "app", down: true, indexed: true },
    ]) {
      expect(() => parseScenario({ ...ok, events: [event] })).toThrow(
        /exactly one of "down" and "indexed"/,
      );
    }
    expect(() =>
      parseScenario({
        ...ok,
        events: [{ atSeconds: 1, node: "app", indexed: 1 }],
      }),
    ).toThrow(/indexed must be true or false/);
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
    expect(at(50).totals.p50Ms!).toBeGreaterThan(at(10).totals.p50Ms! * 10);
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
    expect(at(95).totals.p50Ms!).toBeGreaterThan(10 * at(35).totals.p50Ms!);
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
    expect(end.totals.p50Ms!).toBeCloseTo(at(35).totals.p50Ms!, 0);
  });
});

// Query times from @uptown/content (query-profiles.json), ms.
const Q = {
  pk: queryProfileFromContent("pk-lookup").serviceTimeMs,
  write: queryProfileFromContent("write-transaction").serviceTimeMs,
  range: queryProfileFromContent("indexed-range").serviceTimeMs,
  report: queryProfileFromContent("aggregate-report").serviceTimeMs,
  scan: queryProfileFromContent("unindexed-scan").serviceTimeMs,
};

describe("database-cascade", () => {
  const seconds = secondsOf(cascade);
  const at = (t: number) => seconds[t - 1]!;
  const node = (t: number, id: string, s = seconds): NodeMetrics =>
    s[t - 1]!.nodes.find((n) => n.nodeId === id)!;
  const apps = ["app1", "app2", "app3"];
  // A read is a lookup and 1.2 reports; a write a small transaction.
  const sRead = Q.pk + 1.2 * Q.report;
  const sMix = 0.9 * sRead + 0.1 * Q.write;

  it("runs at town scale on the real database component, its reads heavy queries", () => {
    const parsed = parseScenario(cascade);
    for (const n of parsed.topology.nodes) {
      if (n.spec.id === "server") expect(n.instances).toBeLessThanOrEqual(5);
    }
    expect(
      Math.max(...cascade.clients[0]!.rate.points!.map((p) => p.rps)),
    ).toBeLessThan(100);
    const db = cascade.nodes.find((n) => n.id === "db")!;
    expect(db).not.toHaveProperty("overrides");
    const dbNode = parsed.topology.nodes.find((n) => n.id === "db")!;
    expect(dbNode.spec.id).toBe("database");
    expect(dbNode.spec.concurrencyPerInstance).toBe(2);
    expect(serviceTimeFor(dbNode, "read")).toBeCloseTo(sRead, 6);
    expect(serviceTimeFor(dbNode, "write")).toBeCloseTo(Q.write, 6);
  });

  it("is healthy at low traffic: the database answers in about its bare service time", () => {
    expect(at(20).totals.errorRate).toBeLessThan(1e-6);
    expect(node(20, "app1").utilization).toBeLessThan(0.6);
    expect(node(20, "db").utilization).toBeLessThan(0.6);
    // 0.9 × 23.7 + 0.1 × 1.6 ≈ 21.5 ms: the mix's service time.
    expect(node(20, "db").effectiveServiceMs).toBeCloseTo(sMix, 1);
    expect(node(20, "db").responseMs).toBeLessThan(1.4 * sMix);
  });

  it("as traffic rises the database slows, and the app servers saturate on its wait", () => {
    const end = at(170);
    const db = node(170, "db");
    // Busy but far from full: it never turns anyone away.
    expect(db.utilization).toBeGreaterThan(0.65);
    expect(db.utilization).toBeLessThan(0.85);
    expect(db.queueDepth).toBeLessThan(10);
    expect(db.responseMs).toBeGreaterThan(1.6 * node(20, "db").responseMs);
    for (const id of apps) {
      expect(node(170, id).utilization).toBeGreaterThan(1);
      expect(node(170, id).queueDepth).toBeGreaterThan(200);
    }
    // Throughput tops out near 70 req/s, below the servers' own 90 and
    // the ~83 the database's bare 21.5 ms would allow them: its queueing
    // delay costs the rest.
    const peak = Math.max(...seconds.map((s) => s.totals.throughput));
    expect(peak).toBeGreaterThan(68);
    expect(peak).toBeLessThan(73);
    expect(end.totals.offeredRate).toBeCloseTo(82, 6);
    // Requests that waited the app servers' 30 s time out.
    expect(end.totals.errorRate).toBeGreaterThan(1);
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
      node(120, "app1").queueDepth + 50,
    );
  });

  it("each server thread is held for its own 200 ms plus the database's response", () => {
    const app = node(170, "app1");
    const db = node(170, "db");
    expect(app.downstreamMs).toBeCloseTo(db.responseMs, 0);
    expect(app.effectiveServiceMs).toBeCloseTo(200 + db.responseMs, 0);
    expect(app.effectiveServiceMs).toBeGreaterThan(240);
  });

  it("with plain key lookups for reads the same servers carry all 82 req/s", () => {
    const light = secondsOf({
      ...cascade,
      nodes: cascade.nodes.map((n) =>
        n.id === "db" ? { id: n.id, component: n.component } : n,
      ),
    });
    const end = light.at(-10)!;
    expect(end.totals.throughput).toBeCloseTo(82, 1);
    expect(end.totals.errorRate).toBeLessThan(1e-6);
    expect(node(170, "app1", light).utilization).toBeLessThan(0.95);
    expect(node(170, "db", light).utilization).toBeLessThan(0.1);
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
  const sRead = Q.pk + 1.2 * Q.report;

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
    expect(end.totals.throughput).toBeCloseTo(82, 1);
    for (const s of after) expect(s.totals.errorRate).toBeLessThan(1e-6);
    expect(before.at(-1)!.totals.throughput).toBeLessThan(73);
    expect(before.at(-1)!.totals.errorRate).toBeGreaterThan(1);
  });

  it("keeps the app queues short", () => {
    for (const s of after) {
      for (const id of apps) {
        expect(s.nodes.find((n) => n.nodeId === id)!.queueDepth).toBeLessThan(
          15,
        );
      }
    }
    expect(node(before, 180, "app1").queueDepth).toBeGreaterThan(200);
  });

  it("the database sees only the misses and the writes, a lighter mix", () => {
    const db = node(after, 20, "db");
    expect(db.arrivalRate).toBeCloseTo(
      missShare * after[19]!.totals.offeredRate,
      0, // within a tick's worth of the ramp
    );
    // Its service time follows that mix: 0.063 heavy reads and 0.1 cheap
    // writes, ≈ 10 ms, below the 21.5 ms of the full mix.
    const s = (0.9 * 0.07 * sRead + 0.1 * Q.write) / missShare;
    expect(db.effectiveServiceMs).toBeCloseTo(s, 1);
    expect(db.effectiveServiceMs).toBeLessThan(
      node(before, 20, "db").effectiveServiceMs,
    );
    const peak = (x: Snapshot[]) =>
      Math.max(
        ...x.map((y) => y.nodes.find((n) => n.nodeId === "db")!.utilization),
      );
    expect(peak(after)).toBeLessThan(0.1);
    expect(peak(before)).toBeGreaterThan(0.7);
  });

  it("cuts each app thread's time: hits answer in the cache's 0.7 ms", () => {
    const cache = node(after, 170, "cache");
    const db = node(after, 170, "db");
    expect(cache.completedRate).toBeCloseTo(0.9 * 0.93 * 82, 1);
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
      expect(node(before, 170, id).effectiveServiceMs).toBeGreaterThan(240);
    }
  });
});

describe("database-cascade-cache-down", () => {
  const seconds = secondsOf(cascadeCacheDown);
  const node = (t: number, id: string): NodeMetrics =>
    seconds[t - 1]!.nodes.find((n) => n.nodeId === id)!;

  it("with the cache down every read goes to the database and the app servers saturate", () => {
    expect(node(129, "db").arrivalRate).toBeLessThan(0.17 * 82);
    expect(node(140, "cache").down).toBe(true);
    expect(node(140, "cache").errorRate).toBe(0);
    // The bypassed cache hands everything that reaches it to the database.
    expect(node(140, "db").arrivalRate).toBeCloseTo(
      node(140, "cache").arrivalRate,
      6,
    );
    expect(node(140, "cache").completedRate).toBe(0);
    expect(node(140, "db").utilization).toBeGreaterThan(0.7);
    expect(node(140, "app1").effectiveServiceMs).toBeGreaterThan(240);
    expect(node(159, "app1").queueDepth).toBeGreaterThan(
      node(130, "app1").queueDepth + 80,
    );
    expect(node(159, "app1").p99Ms).toBeGreaterThan(20_000);
  });

  it("when the cache returns the servers drain the backlog with no errors", () => {
    expect(node(162, "cache").down).toBe(false);
    expect(seconds[161]!.totals.throughput).toBeGreaterThan(86);
    for (const s of seconds.slice(162))
      expect(s.totals.errorRate).toBeLessThan(1e-6);
    expect(node(240, "app1").queueDepth).toBeLessThan(15);
  });
});

describe("database-write-heavy: payday deposits swamp one database", () => {
  const seconds = secondsOf(writeHeavy);
  const node = (t: number, id: string, s = seconds): NodeMetrics =>
    s[t - 1]!.nodes.find((n) => n.nodeId === id)!;
  // A read is one lookup; a deposit a transaction plus a report.
  const S = { read: Q.pk, write: Q.write + Q.report };
  const mixS = (reads: number, writes: number) =>
    (reads * S.read + writes * S.write) / (reads + writes);

  it("runs on one database instance, at town scale", () => {
    const parsed = parseScenario(writeHeavy);
    const dbs = parsed.topology.nodes.filter((n) => n.spec.id === "database");
    expect(dbs).toHaveLength(1);
    expect(dbs[0]!.instances).toBe(1);
    expect(serviceTimeFor(dbs[0]!, "write")).toBeCloseTo(S.write, 6);
    for (const n of parsed.topology.nodes) {
      if (n.spec.id === "server") expect(n.instances).toBeLessThanOrEqual(5);
    }
    expect(seconds.at(-1)!.totals.offeredRate).toBeCloseTo(120, 6);
  });

  it("starts healthy, and the database's service time rises as the mix shifts to deposits", () => {
    expect(seconds[9]!.totals.errorRate).toBeLessThan(1e-6);
    // 20 reads and ~13 deposits/s at 10 s; 20 and 100 at the peak.
    expect(node(10, "db").effectiveServiceMs).toBeCloseTo(
      mixS(20, 5 + (95 * 10) / 120),
      0,
    );
    expect(node(170, "db").effectiveServiceMs).toBeCloseTo(mixS(20, 100), 1);
    expect(node(170, "db").effectiveServiceMs).toBeGreaterThan(
      2 * node(10, "db").effectiveServiceMs,
    );
  });

  it("the database fills and slows; the app servers' threads run out and they turn requests away", () => {
    const db = node(170, "db");
    expect(db.utilization).toBeGreaterThan(0.85);
    expect(db.utilization).toBeLessThan(0.95);
    expect(db.responseMs).toBeGreaterThan(3 * db.effectiveServiceMs);
    // Its clients are the app servers' 30 threads, far fewer than
    // PgBouncer's 100: the database never refuses anyone.
    for (const s of seconds)
      expect(s.nodes.find((n) => n.nodeId === "db")!.errorRate).toBeLessThan(
        1e-6,
      );
    for (const id of ["app1", "app2"]) {
      expect(node(170, id).utilization).toBeGreaterThan(1);
      expect(node(180, id).queueDepth).toBeCloseTo(511, 0);
    }
    const end = seconds.at(-1)!;
    expect(end.totals.errorRate).toBeGreaterThan(10);
    expect(
      node(180, "app1").errorRate + node(180, "app2").errorRate,
    ).toBeCloseTo(end.totals.errorRate, 6);
    expect(node(170, "lb").utilization).toBeLessThan(0.05);
    // Before the deposits fill the database, nothing fails.
    for (const s of seconds.slice(0, 100))
      expect(s.totals.errorRate).toBeLessThan(1e-6);
  });

  it("the write path is the bottleneck: the same load as reads alone is fine", () => {
    const asReads = secondsOf({
      ...writeHeavy,
      clients: writeHeavy.clients.map((c) => ({ ...c, mix: { read: 100 } })),
    });
    const end = asReads.at(-1)!;
    expect(end.totals.offeredRate).toBeCloseTo(120, 6);
    expect(end.totals.throughput).toBeCloseTo(120, 1);
    for (const s of asReads) expect(s.totals.errorRate).toBeLessThan(1e-6);
    expect(node(170, "db", asReads).utilization).toBeCloseTo(
      (120 * S.read) / 2_000,
      2,
    );
  });
});

describe("missing-index: the bakery's order history page", () => {
  const seconds = secondsOf(missingIndex);
  const node = (t: number, id: string, s = seconds): NodeMetrics =>
    s[t - 1]!.nodes.find((n) => n.nodeId === id)!;
  const sRead = (scan: number) => 0.6 * Q.pk + 0.8 * scan;

  it("runs unindexed scans until the index is added at 120 s", () => {
    const parsed = parseScenario(missingIndex);
    const db = parsed.topology.nodes.find((n) => n.id === "db")!;
    expect(db.indexed).toBe(false);
    expect(serviceTimeFor(db, "read")).toBeCloseTo(sRead(Q.scan), 6);
    expect(parsed.events).toEqual([
      { atSeconds: 120, node: "db", indexed: true },
    ]);
    for (const n of parsed.topology.nodes) {
      if (n.spec.id === "server") expect(n.instances).toBeLessThanOrEqual(5);
    }
    // The scans dominate: one in five queries, almost all the vCPU time.
    expect((0.8 * Q.scan) / sRead(Q.scan)).toBeGreaterThan(0.95);
  });

  it("without the index the database melts the site at 35 req/s", () => {
    const db = node(110, "db");
    expect(db.utilization).toBeGreaterThan(0.8);
    expect(db.responseMs).toBeGreaterThan(200);
    expect(db.errorRate).toBeLessThan(1e-6);
    const app = node(110, "app");
    expect(app.utilization).toBeGreaterThan(1.2);
    expect(app.queueDepth).toBeCloseTo(511, 0);
    expect(seconds[109]!.totals.errorFraction).toBeGreaterThan(0.2);
    expect(seconds[109]!.totals.throughput).toBeLessThan(27);
  });

  it("with the index everything is calm: the backlog drains and nothing fails", () => {
    // Draining: the servers run well above the offered 35 req/s.
    expect(seconds[124]!.totals.throughput).toBeGreaterThan(55);
    for (const s of seconds.slice(120))
      expect(s.totals.errorRate).toBeLessThan(1e-6);
    const db = node(170, "db");
    expect(db.effectiveServiceMs).toBeLessThan(2);
    expect(db.utilization).toBeLessThan(0.05);
    expect(db.responseMs).toBeLessThan(3);
    expect(node(170, "app").queueDepth).toBeLessThan(1);
    expect(seconds[169]!.totals.throughput).toBeCloseTo(35, 3);
    expect(seconds[169]!.totals.p99Ms).toBeLessThan(250);
  });

  it("indexed from the start, the same traffic never troubles it", () => {
    const calm = secondsOf({
      ...missingIndex,
      nodes: missingIndex.nodes.map((n) =>
        n.id === "db" ? { ...n, indexed: true } : n,
      ),
      events: [],
    });
    for (const s of calm) expect(s.totals.errorRate).toBeLessThan(1e-6);
    expect(
      Math.max(
        ...calm.map((s) => s.nodes.find((n) => n.nodeId === "db")!.utilization),
      ),
    ).toBeLessThan(0.05);
    expect(node(110, "db", calm).effectiveServiceMs).toBeCloseTo(
      0.85 * sRead(Q.range) + 0.15 * Q.write,
      1,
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
