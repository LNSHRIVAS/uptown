import { componentDefaults } from "@uptown/content";
import { describe, expect, it } from "vitest";
import { componentSpecFromContent } from "./content";
import { run, createSim } from "./engine";
import { validateTopology } from "./topology";

describe("every component in @uptown/content", () => {
  it("cites a source for every default", () => {
    for (const [id, component] of Object.entries(componentDefaults)) {
      for (const [key, field] of Object.entries(component)) {
        if (typeof field !== "object" || key === "sizes") continue;
        // Plain values; a data store's queries are counts by profile, a
        // server's per-type times a map, a CDN's cached types a list.
        expect(
          ["queries", "serviceTimeByType", "cachedTypes"].includes(key)
            ? ["object"]
            : ["number", "boolean", "string"],
          `${id}.${key}`,
        ).toContain(typeof field.value);
        expect(field.source.trim().length, `${id}.${key}`).toBeGreaterThan(10);
      }
    }
  });

  it("is a valid component spec", () => {
    for (const component of Object.values(componentDefaults)) {
      const spec = componentSpecFromContent(component);
      expect(() =>
        validateTopology({
          nodes: [{ id: "x", spec, instances: 1 }],
          edges: [],
        }),
      ).not.toThrow();
    }
  });
});

describe("load-balancer component defaults", () => {
  const lb = componentSpecFromContent(componentDefaults["load-balancer"]);
  const server = componentSpecFromContent(componentDefaults.server);

  it("health-checks its targets; an app server does not", () => {
    expect(lb.healthChecks).toBe(true);
    expect(server.healthChecks).toBe(false);
  });

  it("is very fast and has far more capacity than the servers behind it", () => {
    expect(lb.serviceTimeMs).toBeLessThan(1);
    const capacity = (s: typeof lb) =>
      (s.concurrencyPerInstance * 1000) / s.serviceTimeMs;
    expect(capacity(lb)).toBeGreaterThan(1_000 * capacity(server));
    // It waits longer than its targets do, so their timeouts fire first.
    expect(lb.timeoutMs).toBeGreaterThan(server.timeoutMs);
  });

  it("is a managed AWS ALB: no practical connection limit at town scale, 60 s idle timeout", () => {
    // Even every connection a town's servers could keep busy for the full
    // timeout (dozens of servers × hundreds of req/s × 60 s) fits.
    expect(lb.concurrencyPerInstance).toBeGreaterThanOrEqual(100_000);
    expect(lb.timeoutMs).toBe(60_000);
    for (const field of [
      "concurrencyPerInstance",
      "timeoutMs",
      "costPerInstanceHour",
      "queueCapacity",
    ] as const) {
      expect(componentDefaults["load-balancer"][field].source).toMatch(
        /ALB|Application Load Balancer|Elastic Load Balancing/,
      );
      expect(componentDefaults["load-balancer"][field].source).not.toMatch(
        /nginx/i,
      );
    }
  });

  it("in front of 3 servers at 30 req/s: barely busy, adds well under 1 ms", () => {
    const traffic = (to: string) => [{ to, rates: { read: 30 } }];
    const apps = ["a", "b", "c"].map((id) => ({
      id,
      spec: server,
      instances: 1,
    }));
    const behind = run(
      createSim(
        {
          nodes: [{ id: "lb", spec: lb, instances: 1 }, ...apps],
          edges: apps.map((a) => ({ from: "lb", to: a.id })),
        },
        { seed: 1 },
      ),
      600,
      traffic("lb"),
    ).snapshots.at(-1)!;
    const alone = run(
      createSim(
        { nodes: [{ id: "a", spec: server, instances: 1 }], edges: [] },
        { seed: 1 },
      ),
      600,
      [{ to: "a", rates: { read: 10 } }],
    ).snapshots.at(-1)!;
    const balancer = behind.nodes.find((n) => n.nodeId === "lb")!;
    // Its connections are held while the servers answer (~230 ms each):
    // 30 req/s × 0.23 s ≈ 7 connections, a sliver of what it can hold.
    expect(balancer.inCall).toBeGreaterThan(5);
    expect(balancer.inCall).toBeLessThan(10);
    expect(balancer.utilization).toBeLessThan(0.001);
    expect(behind.totals.p50Ms! - alone.totals.p50Ms!).toBeGreaterThan(0);
    expect(behind.totals.p50Ms! - alone.totals.p50Ms!).toBeLessThan(1);
  });
});

describe("server component defaults from @uptown/content", () => {
  const server = componentDefaults.server;

  it("is a valid component spec", () => {
    const spec = componentSpecFromContent(server);
    expect(spec.id).toBe("server");
    expect(() =>
      validateTopology({
        nodes: [{ id: "app", spec, instances: 1 }],
        edges: [],
      }),
    ).not.toThrow();
  });

  it("has realistic orders of magnitude for one web app server", () => {
    const spec = componentSpecFromContent(server);
    expect(spec.serviceTimeMs).toBeGreaterThanOrEqual(10);
    expect(spec.serviceTimeMs).toBeLessThanOrEqual(1_000);
    expect(spec.concurrencyPerInstance).toBe(3);
    // A timeout far longer than the service time, so a healthy node never trips it.
    expect(spec.timeoutMs).toBeGreaterThan(100 * spec.serviceTimeMs);
  });

  it("one default instance at 90% load (13.5 req/s) waits ≈ 550 ms and stays healthy", () => {
    const spec = componentSpecFromContent(server);
    // Throughput is derived: 3 threads × 1000 / 200 ms = 15 req/s.
    const rate = 0.9 * 15;
    const { snapshots } = run(
      createSim(
        { nodes: [{ id: "app", spec, instances: 1 }], edges: [] },
        { seed: 1 },
      ),
      6_000,
      [{ to: "app", rates: { read: rate } }],
    );
    const app = snapshots.at(-1)!.nodes[0]!;
    expect(app.utilization).toBeCloseTo(0.9);
    expect(app.errorRate).toBeLessThan(1e-6);
    // p50 = S + Wq·ln2 with Wq ≈ 550 ms (Sakasegawa, c = 3).
    expect(app.p50Ms).toBeGreaterThan(200 + 540 * Math.LN2);
    expect(app.p50Ms).toBeLessThan(200 + 560 * Math.LN2);
  });
});

describe("cache component defaults", () => {
  const cache = componentSpecFromContent(componentDefaults.cache);
  const server = componentSpecFromContent(componentDefaults.server);
  const capacity = (s: typeof cache) =>
    (s.concurrencyPerInstance * 1000) / s.serviceTimeMs;

  it("answers in under a millisecond, with Redis-benchmark throughput", () => {
    expect(cache.serviceTimeMs).toBeLessThan(1);
    // ~72,000 req/s from redis-benchmark (50 clients, no pipelining).
    expect(capacity(cache)).toBeGreaterThan(50_000);
    expect(capacity(cache)).toBeLessThan(200_000);
    expect(capacity(cache)).toBeGreaterThan(1_000 * capacity(server));
  });

  it("has a default hit rate inside its sourced range, fails open and is cache-aside", () => {
    const { hitRate } = componentDefaults.cache;
    expect(hitRate).toBeDefined();
    expect(hitRate!.min).toBeGreaterThan(0.5);
    expect(hitRate!.max).toBeLessThanOrEqual(1);
    expect(hitRate!.value).toBeGreaterThanOrEqual(hitRate!.min);
    expect(hitRate!.value).toBeLessThanOrEqual(hitRate!.max);
    expect(cache.hitRate).toBe(hitRate!.value);
    expect(cache.failOpen).toBe(true);
    expect(cache.aside).toBe(true);
    // Other components answer nothing themselves and fail closed.
    expect(server.hitRate).toBe(0);
    expect(server.failOpen).toBe(false);
    expect(server.aside).toBe(false);
  });

  it("gives up on a slow cache long before an app server's own timeout", () => {
    expect(cache.timeoutMs).toBeGreaterThan(100 * cache.serviceTimeMs);
    expect(cache.timeoutMs).toBeLessThan(server.timeoutMs);
  });
});
