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
  Snapshot,
  Topology,
} from "./types";

// Test fixtures, not defaults: real component numbers live in @uptown/content.
const web: ComponentSpec = {
  id: "web",
  name: "Web server",
  throughputPerInstance: 100,
  serviceTimeMs: 20,
  costPerInstanceHour: 0.5,
  queueCapacity: 50,
  timeoutMs: 1_000,
};
const lb: ComponentSpec = {
  id: "lb",
  name: "Load balancer",
  throughputPerInstance: 10_000,
  serviceTimeMs: 1,
  costPerInstanceHour: 0.25,
  queueCapacity: 1_000,
  timeoutMs: 1_000,
};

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

const chain: Topology = {
  nodes: [node("lb", lb), node("app", web, 2)],
  edges: [{ from: "lb", to: "app" }],
  ingress: [{ to: "lb", rates: { read: 40, write: 10 } }],
};

describe("createSim", () => {
  it("defaults to the content tick rate of 10 ticks per simulated second", () => {
    expect(simDefaults.ticksPerSecond.value).toBe(10);
    const sim = createSim(chain, { seed: 1 });
    expect(sim.config.ticksPerSecond).toBe(10);
    expect(sim.tick).toBe(0);
  });

  it("computes the topological order once, up front", () => {
    const sim = createSim(
      { ...chain, nodes: [...chain.nodes].reverse() },
      { seed: 1 },
    );
    expect(sim.order).toEqual(["lb", "app"]);
  });

  it("rejects cyclic or malformed topologies", () => {
    const cyclic: Topology = {
      ...chain,
      edges: [...chain.edges, { from: "app", to: "lb" }],
    };
    expect(() => createSim(cyclic, { seed: 1 })).toThrow(TopologyError);
    expect(() => createSim(cyclic, { seed: 1 })).toThrow(/cycle/);
    expect(() =>
      createSim({ ...chain, edges: [{ from: "lb", to: "nope" }] }, { seed: 1 }),
    ).toThrow(/unknown node "nope"/);
  });

  it("rejects a tick rate that is not a positive integer", () => {
    for (const bad of [0, -10, 2.5, Number.NaN]) {
      expect(() => createSim(chain, { seed: 1, ticksPerSecond: bad })).toThrow(
        /ticksPerSecond/,
      );
    }
  });
});

describe("step", () => {
  it("advances one fixed tick and reports simulated time", () => {
    const first = step(createSim(chain, { seed: 1 }));
    expect(first.snapshot.tick).toBe(1);
    expect(first.snapshot.timeSeconds).toBeCloseTo(0.1);
    expect(first.sim.tick).toBe(1);

    const { snapshots } = run(
      createSim(chain, { seed: 1, ticksPerSecond: 20 }),
      20,
    );
    expect(snapshots.at(-1)?.timeSeconds).toBeCloseTo(1);
  });

  it("is pure: the input sim is untouched and stepping it twice gives the same result", () => {
    const sim = createSim(chain, { seed: 3 });
    const a = step(sim);
    const b = step(sim);
    expect(sim.tick).toBe(0);
    expect(a).toEqual(b);
  });

  it("returns a deeply immutable snapshot", () => {
    const { snapshot } = step(createSim(chain, { seed: 1 }));
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.nodes)).toBe(true);
    expect(snapshot.nodes.every((n) => Object.isFrozen(n))).toBe(true);
    expect(Object.isFrozen(snapshot.totals)).toBe(true);
    expect(() => {
      (snapshot.totals as { errorRate: number }).errorRate = 99;
    }).toThrow(TypeError);
  });

  it("is deterministic: same topology, config and seed give identical runs", () => {
    const a = run(createSim(chain, { seed: 42 }), 100);
    const b = run(createSim(chain, { seed: 42 }), 100);
    expect(a.snapshots).toEqual(b.snapshots);
    expect(a.sim).toEqual(b.sim);
  });

  it("lists node metrics in topological order", () => {
    const sim = createSim(
      { ...chain, nodes: [...chain.nodes].reverse() },
      { seed: 1 },
    );
    expect(step(sim).snapshot.nodes.map((n) => n.nodeId)).toEqual([
      "lb",
      "app",
    ]);
  });
});

describe("traffic flow", () => {
  it("forwards served traffic downstream and reports utilization against capacity", () => {
    const { snapshot } = step(createSim(chain, { seed: 1 }));
    const app = metrics(snapshot, "app");
    expect(metrics(snapshot, "lb").arrivalRate).toBe(50);
    expect(app.arrivalRate).toBe(50);
    expect(app.servedRate).toBeCloseTo(50);
    expect(app.errorRate).toBeCloseTo(0);
    // 2 instances × 100 req/s = 200 req/s capacity.
    expect(app.utilization).toBeCloseTo(0.25);
    expect(snapshot.totals.offeredRate).toBe(50);
    expect(snapshot.totals.completedRate).toBe(50);
  });

  it("routes by request type: filtered edges only carry their type", () => {
    const t: Topology = {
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
    const { snapshot } = step(createSim(t, { seed: 1 }));
    expect(metrics(snapshot, "cdn").arrivalRate).toBe(60);
    expect(metrics(snapshot, "app").arrivalRate).toBe(40);
    expect(metrics(snapshot, "db").arrivalRate).toBe(10);
    // Reads end at app, statics at cdn, writes at db: all 100 complete.
    expect(snapshot.totals.completedRate).toBe(100);
  });

  it("splits a request type evenly across the edges that accept it", () => {
    const t: Topology = {
      nodes: [node("lb", lb), node("a"), node("b")],
      edges: [
        { from: "lb", to: "a" },
        { from: "lb", to: "b", filter: "all" },
      ],
      ingress: [{ to: "lb", rates: { read: 80 } }],
    };
    const { snapshot } = step(createSim(t, { seed: 1 }));
    expect(metrics(snapshot, "a").arrivalRate).toBe(40);
    expect(metrics(snapshot, "b").arrivalRate).toBe(40);
  });

  it("sums traffic from several upstreams and several ingress points", () => {
    const edges: Edge[] = [
      { from: "a", to: "db" },
      { from: "b", to: "db" },
    ];
    const t: Topology = {
      nodes: [node("a"), node("b"), node("db", web, 2)],
      edges,
      ingress: [
        { to: "a", rates: { read: 30 } },
        { to: "b", rates: { write: 20 } },
        { to: "db", rates: { read: 5 } },
      ],
    };
    const { snapshot } = step(createSim(t, { seed: 1 }));
    expect(metrics(snapshot, "db").arrivalRate).toBe(55);
    expect(snapshot.totals.offeredRate).toBe(55);
  });

  it("once an overloaded node's queue is full, it serves at capacity and fails the excess", () => {
    const t: Topology = {
      nodes: [node("lb", lb), node("app"), node("db", lb)],
      edges: [
        { from: "lb", to: "app" },
        { from: "app", to: "db" },
      ],
      ingress: [{ to: "lb", rates: { read: 250 } }],
    };
    // 150 req/s of excess fills app's 50-request queue in a few ticks.
    const { snapshots } = run(createSim(t, { seed: 1 }), 10);
    const first = metrics(snapshots[0]!, "app");
    expect(first.errorRate).toBe(0);
    expect(first.queueDepth).toBeCloseTo(15);

    const last = snapshots.at(-1)!;
    const app = metrics(last, "app");
    expect(app.utilization).toBeCloseTo(2.5);
    expect(app.queueDepth).toBeCloseTo(web.queueCapacity);
    expect(app.servedRate).toBeCloseTo(100);
    expect(app.errorRate).toBeCloseTo(150);
    // Only what app served reaches the database.
    expect(metrics(last, "db").arrivalRate).toBeCloseTo(100);
    expect(last.totals.completedRate).toBeCloseTo(100);
    expect(last.totals.errorRate).toBeCloseTo(150);
  });

  it("conserves requests once queues are full: offered = completed + errors", () => {
    const t: Topology = {
      nodes: [node("lb", lb), node("a"), node("b", web, 3), node("db")],
      edges: [
        { from: "lb", to: "a" },
        { from: "lb", to: "b" },
        { from: "a", to: "db", filter: "write" },
        { from: "b", to: "db", filter: "write" },
      ],
      ingress: [{ to: "lb", rates: { read: 300, write: 120, static: 7 } }],
    };
    const { snapshots } = run(createSim(t, { seed: 1 }), 50);
    const { totals } = snapshots.at(-1)!;
    expect(totals.completedRate + totals.errorRate).toBeCloseTo(
      totals.offeredRate,
    );
    expect(totals.errorRate).toBeGreaterThan(0);
  });

  it("an idle node reports zero load but still costs money", () => {
    const t: Topology = {
      nodes: [node("app", web, 3)],
      edges: [],
      ingress: [],
    };
    const app = metrics(step(createSim(t, { seed: 1 })).snapshot, "app");
    expect(app.arrivalRate).toBe(0);
    expect(app.utilization).toBe(0);
    expect(app.costPerHour).toBeCloseTo(1.5);
  });
});

describe("latency and cost", () => {
  it("an idle or lightly loaded node responds in about its service time, tail included", () => {
    const t: Topology = {
      nodes: [node("app", web, 4)],
      edges: [],
      ingress: [{ to: "app", rates: { read: 10 } }],
    };
    const app = metrics(step(createSim(t, { seed: 1 })).snapshot, "app");
    // The exponential tail applies to queueing delay only (CLAUDE.md), so
    // with almost no queueing p50 ≈ p99 ≈ S.
    expect(app.p50Ms).toBeCloseTo(web.serviceTimeMs, 1);
    expect(app.p99Ms).toBeCloseTo(web.serviceTimeMs, 1);
    expect(app.queueDepth).toBeCloseTo(0, 3);

    const idle = metrics(
      step(createSim({ ...t, ingress: [] }, { seed: 1 })).snapshot,
      "app",
    );
    expect(idle.p99Ms).toBe(web.serviceTimeMs);
  });

  it("totals the running cost of every instance", () => {
    const { snapshot } = step(createSim(chain, { seed: 1 }));
    expect(metrics(snapshot, "app").costPerHour).toBeCloseTo(1);
    expect(snapshot.totals.costPerHour).toBeCloseTo(1.25);
  });
});

describe("queueing over time", () => {
  const single = (rate: number, instances = 1): Topology => ({
    nodes: [node("app", web, instances)],
    edges: [],
    ingress: [{ to: "app", rates: { read: rate } }],
  });

  it("doubling instances at the same load lowers utilization and latency", () => {
    const one = metrics(
      step(createSim(single(80, 1), { seed: 1 })).snapshot,
      "app",
    );
    const two = metrics(
      step(createSim(single(80, 2), { seed: 1 })).snapshot,
      "app",
    );
    expect(one.utilization).toBeCloseTo(0.8);
    expect(two.utilization).toBeCloseTo(0.4);
    expect(two.p50Ms).toBeLessThan(one.p50Ms);
    expect(two.p99Ms).toBeLessThan(one.p99Ms);
  });

  it("above 100% utilization, queue depth grows tick over tick", () => {
    const { snapshots } = run(createSim(single(120), { seed: 1 }), 20);
    const depths = snapshots.map((s) => metrics(s, "app").queueDepth);
    // 20 req/s of excess at 10 ticks/s: +2 requests per tick, until the
    // 50-request queue is full.
    expect(depths[0]).toBeCloseTo(2);
    for (let i = 1; i < depths.length; i++) {
      if (depths[i - 1]! < web.queueCapacity - 2) {
        expect(depths[i]!).toBeGreaterThan(depths[i - 1]!);
      }
    }
    expect(depths[9]).toBeCloseTo(20);
    // Waiting grows with the queue, so latency climbs too.
    const p50s = snapshots.map((s) => metrics(s, "app").p50Ms);
    expect(p50s[9]!).toBeGreaterThan(p50s[0]!);
  });

  it("carries the backlog in the sim between ticks as plain immutable data", () => {
    const { sim } = run(createSim(single(120), { seed: 1 }), 5);
    expect(sim.queues["app"]?.read).toBeCloseTo(10);
    expect(Object.isFrozen(sim.queues)).toBe(true);
    expect(Object.isFrozen(sim.queues["app"])).toBe(true);
    expect(JSON.parse(JSON.stringify(sim.queues))).toEqual(sim.queues);
  });

  it("when the queue is full, errors appear and served rate caps at capacity", () => {
    const { snapshots } = run(createSim(single(160), { seed: 1 }), 30);
    const before = metrics(snapshots[0]!, "app");
    expect(before.errorRate).toBe(0);
    const full = metrics(snapshots.at(-1)!, "app");
    expect(full.queueDepth).toBeCloseTo(web.queueCapacity);
    expect(full.servedRate).toBeCloseTo(web.throughputPerInstance);
    expect(full.errorRate).toBeCloseTo(60);
  });

  it("drains the backlog after a spike, then returns to normal latency", () => {
    const overloaded = run(createSim(single(150), { seed: 1 }), 5).sim;
    const calm: Sim = { ...overloaded, topology: single(50) };
    const { snapshots } = run(calm, 30);
    const first = metrics(snapshots[0]!, "app");
    expect(first.servedRate).toBeCloseTo(100);
    const last = metrics(snapshots.at(-1)!, "app");
    // Back to steady state: Lq = λ × Wq = 50 req/s × 20 ms = 1 request.
    expect(last.queueDepth).toBeCloseTo(1);
    expect(last.servedRate).toBeCloseTo(50);
    expect(last.p50Ms).toBeLessThan(first.p50Ms);
  });

  it("identical seed and inputs produce identical snapshots, overload included", () => {
    const t: Topology = {
      nodes: [node("lb", lb), node("app", web, 2), node("db")],
      edges: [
        { from: "lb", to: "app" },
        { from: "app", to: "db", filter: "write" },
      ],
      ingress: [{ to: "lb", rates: { read: 150, write: 120 } }],
    };
    const a = run(createSim(t, { seed: 7 }), 200);
    const b = run(createSim(t, { seed: 7 }), 200);
    expect(a.snapshots).toEqual(b.snapshots);
    expect(a.sim).toEqual(b.sim);
    expect(a.snapshots.at(-1)!.totals.errorRate).toBeGreaterThan(0);
  });
});
