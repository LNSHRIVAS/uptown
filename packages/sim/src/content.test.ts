import { componentDefaults } from "@uptown/content";
import { describe, expect, it } from "vitest";
import { serveQueue } from "./queue";
import { componentSpecFromContent } from "./content";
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
    expect(spec.throughputPerInstance).toBeGreaterThanOrEqual(1);
    expect(spec.throughputPerInstance).toBeLessThanOrEqual(10_000);
    // A timeout far longer than the service time, so a healthy node never trips it.
    expect(spec.timeoutMs).toBeGreaterThan(100 * spec.serviceTimeMs);
    // At 70% load a default server is healthy: no errors, latency near S.
    const r = serveQueue({
      arrivalRate: 0.7 * spec.throughputPerInstance,
      instances: 1,
      throughputPerInstance: spec.throughputPerInstance,
      serviceTimeMs: spec.serviceTimeMs,
      queueCapacity: spec.queueCapacity,
      timeoutMs: spec.timeoutMs,
      dtSeconds: 0.1,
      backlog: 0,
    });
    expect(r.errorRate).toBeLessThan(1e-6);
    expect(r.p50Ms).toBeLessThan(3 * spec.serviceTimeMs);
  });
});
