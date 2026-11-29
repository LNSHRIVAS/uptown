import { describe, expect, it } from "vitest";
import { createSim, run } from "./engine";
import { callShares, routeServed } from "./routing";
import type { ComponentSpec, Edge, NodeInstance, Snapshot } from "./types";

const mix = (read = 0, write = 0, statics = 0) => ({
  read,
  write,
  static: statics,
});

describe("routeServed", () => {
  it("splits a request type evenly across every edge that accepts it", () => {
    const edges: Edge[] = [
      { from: "lb", to: "a" },
      { from: "lb", to: "b" },
      { from: "lb", to: "c", filter: "all" },
    ];
    const { forwarded, completed } = routeServed(mix(90, 30), edges);
    for (const to of ["a", "b", "c"]) {
      expect(forwarded.get(to)).toEqual(mix(30, 10));
    }
    expect(completed).toEqual(mix());
  });

  it("a filtered edge carries only its type; unfiltered edges share the rest", () => {
    const edges: Edge[] = [
      { from: "app", to: "cache", filter: "read" },
      { from: "app", to: "db" },
    ];
    const { forwarded } = routeServed(mix(100, 40, 0), edges);
    // Reads go to both accepting edges, half each; writes only to db.
    expect(forwarded.get("cache")).toEqual(mix(50, 0, 0));
    expect(forwarded.get("db")).toEqual(mix(50, 40, 0));
  });

  it("a type no edge accepts has finished its path at this node", () => {
    const edges: Edge[] = [{ from: "app", to: "db", filter: "write" }];
    const { forwarded, completed } = routeServed(mix(70, 20, 10), edges);
    expect(forwarded.get("db")).toEqual(mix(0, 20, 0));
    expect(completed).toEqual(mix(70, 0, 10));
  });

  it("a leaf node completes everything it serves", () => {
    const { forwarded, completed } = routeServed(mix(1, 2, 3), []);
    expect(forwarded.size).toBe(0);
    expect(completed).toEqual(mix(1, 2, 3));
  });

  it("two edges to the same node each take a share, so the node gets both", () => {
    const edges: Edge[] = [
      { from: "lb", to: "app", filter: "read" },
      { from: "lb", to: "app", filter: "write" },
      { from: "lb", to: "cdn", filter: "static" },
    ];
    const { forwarded } = routeServed(mix(30, 10, 60), edges);
    expect(forwarded.get("app")).toEqual(mix(30, 10, 0));
    expect(forwarded.get("cdn")).toEqual(mix(0, 0, 60));
  });
});

describe("routing through the engine", () => {
  // A fast fixture so nothing queues: 100 × 1000 / 1 ms = 100,000 req/s.
  const fast: ComponentSpec = {
    id: "fast",
    name: "Fast node",
    concurrencyPerInstance: 100,
    serviceTimeMs: 1,
    costPerInstanceHour: 0,
    queueCapacity: 1_000,
    timeoutMs: 1_000,
  };
  const node = (id: string): NodeInstance => ({ id, spec: fast, instances: 1 });
  const arrival = (s: Snapshot, id: string) =>
    s.nodes.find((n) => n.nodeId === id)!.arrivalRate;

  it("splits, filters and merges along a diamond: lb → (a, b) → db for writes only", () => {
    const sim = createSim(
      {
        nodes: [node("lb"), node("a"), node("b"), node("db")],
        edges: [
          { from: "lb", to: "a" },
          { from: "lb", to: "b" },
          { from: "a", to: "db", filter: "write" },
          { from: "b", to: "db", filter: "write" },
        ],
      },
      { seed: 1 },
    );
    const last = run(sim, 100, [
      { to: "lb", rates: { read: 300, write: 100 } },
    ]).snapshots.at(-1)!;
    expect(arrival(last, "a")).toBeCloseTo(200, 6);
    expect(arrival(last, "b")).toBeCloseTo(200, 6);
    // Each app server forwards its 50 req/s of writes; db sees all 100.
    expect(arrival(last, "db")).toBeCloseTo(100, 6);
    expect(last.totals.throughput).toBeCloseTo(400, 6);
  });

  it("forwards served traffic only: what a node fails never reaches downstream", () => {
    const slow: ComponentSpec = {
      ...fast,
      concurrencyPerInstance: 1,
      serviceTimeMs: 100, // 10 req/s
      queueCapacity: 5,
      timeoutMs: 60_000,
    };
    const sim = createSim(
      {
        nodes: [{ id: "app", spec: slow, instances: 1 }, node("db")],
        edges: [{ from: "app", to: "db" }],
      },
      { seed: 1 },
    );
    const last = run(sim, 100, [
      { to: "app", rates: { read: 50 } },
    ]).snapshots.at(-1)!;
    const app = last.nodes.find((n) => n.nodeId === "app")!;
    expect(app.errorRate).toBeGreaterThan(39);
    expect(arrival(last, "db")).toBeCloseTo(app.servedRate, 6);
    expect(arrival(last, "db")).toBeLessThanOrEqual(10);
  });
});

describe("callShares", () => {
  const traffic = mix(60, 20, 20);

  it("gives each edge the share of requests that call it, split like routeServed", () => {
    const edges: Edge[] = [
      { from: "app", to: "db", filter: "write" },
      { from: "app", to: "cacheA", filter: "read" },
      { from: "app", to: "cacheB", filter: "read" },
    ];
    // Writes (20%) all call db; reads (60%) split across two caches; statics call nothing.
    const shares = callShares(traffic, edges);
    expect(shares[0]).toBeCloseTo(0.2, 12);
    expect(shares[1]).toBeCloseTo(0.3, 12);
    expect(shares[2]).toBeCloseTo(0.3, 12);
  });

  it("is all zero for an empty mix or no edges", () => {
    expect(callShares(mix(), [{ from: "a", to: "b" }])).toEqual([0]);
    expect(callShares(traffic, [])).toEqual([]);
  });
});

describe("routing weights", () => {
  it("splits each request type by weight across the edges that accept it", () => {
    const edges: Edge[] = [
      { from: "lb", to: "a", weight: 1 },
      { from: "lb", to: "b", weight: 2 },
      { from: "lb", to: "c", weight: 3 },
    ];
    const { forwarded } = routeServed(mix(60, 12), edges);
    expect(forwarded.get("a")).toEqual(mix(10, 2));
    expect(forwarded.get("b")).toEqual(mix(20, 4));
    expect(forwarded.get("c")).toEqual(mix(30, 6));
  });

  it("defaults to weight 1, so unweighted edges still split evenly", () => {
    const edges: Edge[] = [
      { from: "lb", to: "a" },
      { from: "lb", to: "b", weight: 3 },
    ];
    const { forwarded } = routeServed(mix(40), edges);
    expect(forwarded.get("a")).toEqual(mix(10));
    expect(forwarded.get("b")).toEqual(mix(30));
  });

  it("normalizes weights per type over the edges that accept that type", () => {
    const edges: Edge[] = [
      { from: "app", to: "db", filter: "write", weight: 5 },
      { from: "app", to: "r1", weight: 1 },
      { from: "app", to: "r2", weight: 3 },
    ];
    const { forwarded } = routeServed(mix(40, 90), edges);
    // Reads: r1 and r2 only, 1:3. Writes: all three, 5:1:3.
    expect(forwarded.get("r1")).toEqual(mix(10, 10));
    expect(forwarded.get("r2")).toEqual(mix(30, 30));
    expect(forwarded.get("db")).toEqual(mix(0, 50));
  });

  it("callShares uses the same weighted split", () => {
    const edges: Edge[] = [
      { from: "lb", to: "a", weight: 1 },
      { from: "lb", to: "b", weight: 3 },
    ];
    const shares = callShares(mix(80, 20), edges);
    expect(shares[0]).toBeCloseTo(0.25, 12);
    expect(shares[1]).toBeCloseTo(0.75, 12);
  });
});
