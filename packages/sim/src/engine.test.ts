import { simDefaults } from "@uptown/content";
import { describe, expect, it } from "vitest";
import { createSim, run, step } from "./engine";
import { TopologyError } from "./topology";
import type {
  ComponentSpec,
  Edge,
  NodeInstance,
  NodeMetrics,
  Sim,
  SimConfigInput,
  Snapshot,
  Topology,
  Traffic,
} from "./types";

// Test fixtures, not defaults: real component numbers live in @uptown/content.
const web: ComponentSpec = {
  id: "web",
  name: "Web server",
  concurrencyPerInstance: 2, // 2 × 1000 / 20 ms = 100 req/s per instance
  serviceTimeMs: 20,
  costPerInstanceHour: 0.5,
  queueCapacity: 50,
  timeoutMs: 1_000,
};
const lb: ComponentSpec = {
  id: "lb",
  name: "Load balancer",
  concurrencyPerInstance: 10, // 10 × 1000 / 1 ms = 10,000 req/s per instance
  serviceTimeMs: 1,
  costPerInstanceHour: 0.25,
  queueCapacity: 1_000,
  timeoutMs: 1_000,
};

// A load balancer holds a connection, not a whole thread, per request in
// flight: with this many it never runs out while it waits on a slow
// downstream, so tests of the nodes behind it are not confounded by it.
const wideLb: ComponentSpec = {
  ...lb,
  id: "wide-lb",
  concurrencyPerInstance: 10_000,
};

// The same server with a timeout long enough that a full queue never trips it.
const patientWeb: ComponentSpec = { ...web, id: "patient", timeoutMs: 60_000 };

function node(
  id: string,
  spec: ComponentSpec = web,
  instances = 1,
): NodeInstance {
  return { id, spec, instances };
}

function metrics(snapshot: Snapshot, id: string): NodeMetrics {
  const m = snapshot.nodes.find((n) => n.nodeId === id);
  if (m === undefined) throw new Error(`no metrics for ${id}`);
  return m;
}

/** A topology together with the traffic offered to it on every tick. */
interface Setup extends Topology {
  readonly ingress: Traffic;
}

/** A sim of just the setup's topology: traffic is a step() input, not part of it. */
function start(s: Setup, config: SimConfigInput = { seed: 1 }): Sim {
  return createSim({ nodes: s.nodes, edges: s.edges }, config);
}

/** The last snapshot after running long enough for every queue to settle. */
function settled(s: Setup, ticks = 200): Snapshot {
  return run(start(s), ticks, s.ingress).snapshots.at(-1)!;
}

const chain: Setup = {
  nodes: [node("lb", lb), node("app", web, 2)],
  edges: [{ from: "lb", to: "app" }],
  ingress: [{ to: "lb", rates: { read: 40, write: 10 } }],
};

describe("createSim", () => {
  it("defaults to the content tick rate of 10 ticks per simulated second", () => {
    expect(simDefaults.ticksPerSecond.value).toBe(10);
    const sim = start(chain);
    expect(sim.config.ticksPerSecond).toBe(10);
    expect(sim.tick).toBe(0);
  });

  it("computes the topological order once, up front", () => {
    const sim = start({ ...chain, nodes: [...chain.nodes].reverse() });
    expect(sim.order).toEqual(["lb", "app"]);
  });

  it("rejects cyclic or malformed topologies", () => {
    const cyclic: Setup = {
      ...chain,
      edges: [...chain.edges, { from: "app", to: "lb" }],
    };
    expect(() => start(cyclic)).toThrow(TopologyError);
    expect(() => start(cyclic)).toThrow(/cycle/);
    expect(() =>
      start({ ...chain, edges: [{ from: "lb", to: "nope" }] }),
    ).toThrow(/unknown node "nope"/);
  });

  it("rejects a tick rate that is not a positive integer", () => {
    for (const bad of [0, -10, 2.5, Number.NaN]) {
      expect(() => start(chain, { seed: 1, ticksPerSecond: bad })).toThrow(
        /ticksPerSecond/,
      );
    }
  });
});

describe("step", () => {
  it("advances one fixed tick and reports simulated time", () => {
    const first = step(start(chain, { seed: 1 }), chain.ingress);
    expect(first.snapshot.tick).toBe(1);
    expect(first.snapshot.timeSeconds).toBeCloseTo(0.1);
    expect(first.sim.tick).toBe(1);

    const { snapshots } = run(
      start(chain, { seed: 1, ticksPerSecond: 20 }),
      20,
      chain.ingress,
    );
    expect(snapshots.at(-1)?.timeSeconds).toBeCloseTo(1);
  });

  it("is pure: the input sim is untouched and stepping it twice gives the same result", () => {
    const sim = start(chain, { seed: 3 });
    const a = step(sim, chain.ingress);
    const b = step(sim, chain.ingress);
    expect(sim.tick).toBe(0);
    expect(a).toEqual(b);
  });

  it("returns a deeply immutable snapshot", () => {
    const { snapshot } = step(start(chain, { seed: 1 }), chain.ingress);
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.nodes)).toBe(true);
    expect(snapshot.nodes.every((n) => Object.isFrozen(n))).toBe(true);
    expect(Object.isFrozen(snapshot.totals)).toBe(true);
    expect(() => {
      (snapshot.totals as { errorRate: number }).errorRate = 99;
    }).toThrow(TypeError);
  });

  it("is deterministic: same topology, config and seed give identical runs", () => {
    const a = run(start(chain, { seed: 42 }), 100, chain.ingress);
    const b = run(start(chain, { seed: 42 }), 100, chain.ingress);
    expect(a.snapshots).toEqual(b.snapshots);
    expect(a.sim).toEqual(b.sim);
  });

  it("lists node metrics in topological order", () => {
    const sim = start({ ...chain, nodes: [...chain.nodes].reverse() });
    expect(
      step(sim, chain.ingress).snapshot.nodes.map((n) => n.nodeId),
    ).toEqual(["lb", "app"]);
  });
});

describe("traffic flow", () => {
  it("forwards served traffic downstream and reports utilization against capacity", () => {
    const snapshot = settled(chain);
    const app = metrics(snapshot, "app");
    expect(metrics(snapshot, "lb").arrivalRate).toBe(50);
    expect(app.arrivalRate).toBeCloseTo(50, 6);
    expect(app.servedRate).toBeCloseTo(50, 6);
    expect(app.errorRate).toBeCloseTo(0, 6);
    // 2 instances × 100 req/s = 200 req/s capacity.
    expect(app.utilization).toBeCloseTo(0.25);
    expect(snapshot.totals.offeredRate).toBe(50);
    expect(snapshot.totals.throughput).toBeCloseTo(50, 6);
  });

  it("warms up: requests in service take about S to come out, so the first tick serves less", () => {
    const first = metrics(
      step(start(chain, { seed: 1 }), chain.ingress).snapshot,
      "app",
    );
    expect(first.servedRate).toBeGreaterThan(0);
    expect(first.servedRate).toBeLessThan(50);
    expect(first.errorRate).toBe(0);
  });

  it("routes by request type: filtered edges only carry their type", () => {
    const t: Setup = {
      nodes: [
        node("lb", lb),
        node("cdn", lb),
        node("app", web, 4),
        node("db", web),
      ],
      edges: [
        { from: "lb", to: "cdn", filter: "static" },
        { from: "lb", to: "app", filter: "read" },
        { from: "lb", to: "app", filter: "write" },
        { from: "app", to: "db", filter: "write" },
      ],
      ingress: [{ to: "lb", rates: { read: 30, write: 10, static: 60 } }],
    };
    const snapshot = settled(t);
    expect(metrics(snapshot, "cdn").arrivalRate).toBeCloseTo(60, 6);
    expect(metrics(snapshot, "app").arrivalRate).toBeCloseTo(40, 6);
    expect(metrics(snapshot, "db").arrivalRate).toBeCloseTo(10, 6);
    // Reads end at app, statics at cdn, writes at db: all 100 complete.
    expect(snapshot.totals.throughput).toBeCloseTo(100, 6);
  });

  it("splits a request type evenly across the edges that accept it", () => {
    const t: Setup = {
      nodes: [node("lb", lb), node("a"), node("b")],
      edges: [
        { from: "lb", to: "a" },
        { from: "lb", to: "b", filter: "all" },
      ],
      ingress: [{ to: "lb", rates: { read: 80 } }],
    };
    const snapshot = settled(t);
    expect(metrics(snapshot, "a").arrivalRate).toBeCloseTo(40, 6);
    expect(metrics(snapshot, "b").arrivalRate).toBeCloseTo(40, 6);
  });

  it("sums traffic from several upstreams and several ingress points", () => {
    const edges: Edge[] = [
      { from: "a", to: "db" },
      { from: "b", to: "db" },
    ];
    const t: Setup = {
      nodes: [node("a"), node("b"), node("db", web, 2)],
      edges,
      ingress: [
        { to: "a", rates: { read: 30 } },
        { to: "b", rates: { write: 20 } },
        { to: "db", rates: { read: 5 } },
      ],
    };
    const snapshot = settled(t);
    expect(metrics(snapshot, "db").arrivalRate).toBeCloseTo(55, 6);
    expect(snapshot.totals.offeredRate).toBe(55);
  });

  it("once an overloaded node's queue is full, it serves at about capacity and fails the excess", () => {
    const t: Setup = {
      nodes: [node("lb", wideLb), node("app", patientWeb), node("db", lb)],
      edges: [
        { from: "lb", to: "app" },
        { from: "app", to: "db" },
      ],
      ingress: [{ to: "lb", rates: { read: 250 } }],
    };
    // 150 req/s of excess fills app's 50-request queue in a few ticks.
    const { snapshots } = run(start(t, { seed: 1 }), 30, t.ingress);
    const first = metrics(snapshots[0]!, "app");
    expect(first.errorRate).toBeLessThan(1e-6);
    expect(first.queueDepth).toBeLessThan(web.queueCapacity);

    const last = snapshots.at(-1)!;
    const app = metrics(last, "app");
    // app's threads also wait on its sync call to db, so its capacity is
    // 2 × 1000 / S_eff: a little under the 100 req/s of S alone.
    const capacity = (2 * 1000) / app.effectiveServiceMs;
    expect(app.effectiveServiceMs).toBeGreaterThan(web.serviceTimeMs);
    expect(app.utilization).toBeCloseTo(app.arrivalRate / capacity, 6);
    expect(app.queueDepth).toBeCloseTo(web.queueCapacity, 6);
    expect(app.servedRate).toBeGreaterThan(0.97 * capacity);
    expect(app.servedRate).toBeLessThanOrEqual(capacity);
    expect(app.errorRate).toBeCloseTo(app.arrivalRate - app.servedRate, 6);
    // Only what app served reaches the database.
    expect(metrics(last, "db").arrivalRate).toBeCloseTo(app.servedRate, 6);
    expect(last.totals.throughput).toBeCloseTo(app.servedRate, 6);
  });

  it("conserves requests once queues are full: offered = completed + errors", () => {
    const t: Setup = {
      nodes: [node("lb", wideLb), node("a"), node("b", web, 3), node("db")],
      edges: [
        { from: "lb", to: "a" },
        { from: "lb", to: "b" },
        { from: "a", to: "db", filter: "write" },
        { from: "b", to: "db", filter: "write" },
      ],
      ingress: [{ to: "lb", rates: { read: 300, write: 120, static: 7 } }],
    };
    const { snapshots } = run(start(t, { seed: 1 }), 300, t.ingress);
    const { totals } = snapshots.at(-1)!;
    expect(totals.throughput + totals.errorRate).toBeCloseTo(
      totals.offeredRate,
    );
    expect(totals.errorRate).toBeGreaterThan(0);
  });

  it("an idle node reports zero load but still costs money", () => {
    const t: Setup = {
      nodes: [node("app", web, 3)],
      edges: [],
      ingress: [],
    };
    const app = metrics(step(start(t, { seed: 1 }), t.ingress).snapshot, "app");
    expect(app.arrivalRate).toBe(0);
    expect(app.utilization).toBe(0);
    expect(app.costPerHour).toBeCloseTo(1.5);
  });
});

describe("latency and cost", () => {
  it("an idle or lightly loaded node responds in about its service time, tail included", () => {
    const t: Setup = {
      nodes: [node("app", web, 4)],
      edges: [],
      ingress: [{ to: "app", rates: { read: 10 } }],
    };
    const app = metrics(settled(t), "app");
    // The exponential tail applies to queueing delay only (CLAUDE.md), so
    // with almost no queueing p50 ≈ p99 ≈ S.
    expect(app.p50Ms).toBeCloseTo(web.serviceTimeMs, 1);
    expect(app.p99Ms).toBeCloseTo(web.serviceTimeMs, 1);
    expect(app.queueDepth).toBeCloseTo(0, 3);

    // An idle node served nobody: no latency to report (the queue model
    // alone would say S).
    const idle = metrics(step(start(t), []).snapshot, "app");
    expect(idle.p99Ms).toBeNull();
  });

  it("totals the running cost of every instance", () => {
    const { snapshot } = step(start(chain, { seed: 1 }), chain.ingress);
    expect(metrics(snapshot, "app").costPerHour).toBeCloseTo(1);
    expect(snapshot.totals.costPerHour).toBeCloseTo(1.25);
  });
});

describe("queueing over time", () => {
  const single = (rate: number, instances = 1): Setup => ({
    nodes: [node("app", web, instances)],
    edges: [],
    ingress: [{ to: "app", rates: { read: rate } }],
  });

  it("uses c = instances × concurrencyPerInstance servers", () => {
    // One web instance = 2 servers at S = 20 ms: Sakasegawa at ρ = 0.8, c = 2.
    const app = metrics(settled(single(80), 1_000), "app");
    const c = 2;
    const wqMs = (20 * 0.8 ** (Math.sqrt(2 * (c + 1)) - 1)) / (c * (1 - 0.8));
    expect(app.p50Ms).toBeCloseTo(20 + wqMs * Math.LN2, 0);
  });

  it("doubling instances at the same load lowers utilization and latency", () => {
    const one = metrics(settled(single(80, 1)), "app");
    const two = metrics(settled(single(80, 2)), "app");
    expect(one.utilization).toBeCloseTo(0.8);
    expect(two.utilization).toBeCloseTo(0.4);
    expect(two.p50Ms!).toBeLessThan(one.p50Ms!);
    expect(two.p99Ms!).toBeLessThan(one.p99Ms!);
  });

  it("above 100% utilization, queue depth grows tick over tick", () => {
    const { snapshots } = run(
      start(single(120), { seed: 1 }),
      100,
      single(120).ingress,
    );
    const depths = snapshots.map((s) => metrics(s, "app").queueDepth);
    for (let i = 1; i < depths.length; i++) {
      if (depths[i - 1]! < web.queueCapacity - 1) {
        expect(depths[i]!).toBeGreaterThan(depths[i - 1]!);
      }
    }
    expect(depths.at(-1)!).toBeCloseTo(web.queueCapacity, 6);
    // Waiting grows with the queue, so latency climbs too.
    const p50s = snapshots.map((s) => metrics(s, "app").p50Ms);
    expect(p50s.at(-1)!).toBeGreaterThan(p50s[0]!);
  });

  it("carries the queue in the sim between ticks as plain immutable data", () => {
    const { sim } = run(
      start(single(120), { seed: 1 }),
      5,
      single(120).ingress,
    );
    expect(sim.queues["app"]?.read).toBeGreaterThan(0);
    expect(Object.isFrozen(sim.queues)).toBe(true);
    expect(Object.isFrozen(sim.queues["app"])).toBe(true);
    expect(JSON.parse(JSON.stringify(sim.queues))).toEqual(sim.queues);
  });

  it("when the queue is full, errors appear and served rate caps at capacity", () => {
    const t: Setup = {
      ...single(160),
      nodes: [node("app", patientWeb)],
    };
    const { snapshots } = run(start(t, { seed: 1 }), 100, t.ingress);
    expect(metrics(snapshots[0]!, "app").errorRate).toBeLessThan(1e-6);
    const full = metrics(snapshots.at(-1)!, "app");
    expect(full.queueDepth).toBeCloseTo(web.queueCapacity, 6);
    expect(full.servedRate).toBeLessThanOrEqual(100);
    expect(full.servedRate).toBeGreaterThan(97);
    expect(full.errorRate).toBeCloseTo(160 - full.servedRate, 6);
  });

  it("a full queue whose wait passes the timeout serves almost nothing in time", () => {
    // 50 queued at 100 req/s is a 0.5 s FIFO wait: in time against 1 s,
    // too late against 0.4 s. The servers are just as busy either way.
    const inTime = metrics(settled(single(160), 100), "app");
    const impatient: ComponentSpec = {
      ...web,
      id: "impatient",
      timeoutMs: 400,
    };
    const late = metrics(
      settled({ ...single(160), nodes: [node("app", impatient)] }, 100),
      "app",
    );
    expect(inTime.servedRate).toBeGreaterThan(97);
    expect(late.servedRate).toBeLessThan(1);
    expect(late.errorRate).toBeCloseTo(160 - late.servedRate, 6);
    expect(late.queueDepth).toBeCloseTo(web.queueCapacity, 6);
  });

  it("drains the queue after a spike, then returns to normal latency", () => {
    const overloaded = run(
      start(single(150), { seed: 1 }),
      30,
      single(150).ingress,
    ).sim;
    // Same sim, lighter traffic: load is a step() input, the topology is unchanged.
    const { snapshots } = run(overloaded, 200, single(50).ingress);
    const first = metrics(snapshots[0]!, "app");
    expect(first.servedRate).toBeGreaterThan(95);
    const last = metrics(snapshots.at(-1)!, "app");
    expect(last.servedRate).toBeCloseTo(50, 6);
    expect(last.p50Ms!).toBeLessThan(first.p50Ms!);
  });

  it("identical seed and inputs produce identical snapshots, overload included", () => {
    const t: Setup = {
      nodes: [node("lb", lb), node("app", web, 2), node("db")],
      edges: [
        { from: "lb", to: "app" },
        { from: "app", to: "db", filter: "write" },
      ],
      ingress: [{ to: "lb", rates: { read: 150, write: 120 } }],
    };
    const a = run(start(t, { seed: 7 }), 200, t.ingress);
    const b = run(start(t, { seed: 7 }), 200, t.ingress);
    expect(a.snapshots).toEqual(b.snapshots);
    expect(a.sim).toEqual(b.sim);
    expect(a.snapshots.at(-1)!.totals.errorRate).toBeGreaterThan(0);
  });
});
