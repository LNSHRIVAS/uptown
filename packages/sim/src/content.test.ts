import { componentDefaults } from "@uptown/content";
import { describe, expect, it } from "vitest";
import { componentSpecFromContent } from "./content";
import { run, createSim } from "./engine";
import { validateTopology } from "./topology";

describe("server component defaults from @uptown/content", () => {
  const server = componentDefaults.server;

  it("cites a source for every number", () => {
    for (const [key, field] of Object.entries(server)) {
      if (typeof field !== "object") continue;
      expect(typeof field.value, key).toBe("number");
      expect(field.source.trim().length, key).toBeGreaterThan(10);
    }
  });

  it("is a valid component spec", () => {
    const spec = componentSpecFromContent(server);
    expect(spec.id).toBe("server");
    expect(() =>
      validateTopology({
        nodes: [{ id: "app", spec, instances: 1 }],
        edges: [],
        ingress: [],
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
        {
          nodes: [{ id: "app", spec, instances: 1 }],
          edges: [],
          ingress: [{ to: "app", rates: { read: rate } }],
        },
        { seed: 1 },
      ),
      6_000,
    );
    const app = snapshots.at(-1)!.nodes[0]!;
    expect(app.utilization).toBeCloseTo(0.9);
    expect(app.errorRate).toBeLessThan(1e-6);
    // p50 = S + Wq·ln2 with Wq ≈ 550 ms (Sakasegawa, c = 3).
    expect(app.p50Ms).toBeGreaterThan(200 + 540 * Math.LN2);
    expect(app.p50Ms).toBeLessThan(200 + 560 * Math.LN2);
  });
});
