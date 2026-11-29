// CDN: a hit share of static requests answered at the edge, misses on to the
// origin, billed per request (CLAUDE.md, "CDN").

import { componentDefaults } from "@uptown/content";
import { describe, expect, it } from "vitest";
import { componentSpecFromContent } from "./content";
import { createSim, run } from "./engine";
import { serviceTimeFor } from "./service";
import type {
  ComponentSpec,
  NodeInstance,
  NodeMetrics,
  Snapshot,
  Topology,
  Traffic,
} from "./types";

const cdn = componentSpecFromContent(componentDefaults.cdn);
const server = componentSpecFromContent(componentDefaults.server);

// Test fixture, not a default: an origin with room to spare, so only the
// CDN's split matters.
const origin: ComponentSpec = {
  id: "origin",
  name: "Origin",
  concurrencyPerInstance: 100,
  serviceTimeMs: 10,
  costPerInstanceHour: 0,
  queueCapacity: 1_000,
  timeoutMs: 30_000,
};

const node = (
  id: string,
  spec: ComponentSpec,
  instances = 1,
  extra: Partial<NodeInstance> = {},
): NodeInstance => ({ id, spec, instances, ...extra });

function metrics(s: Snapshot, id: string): NodeMetrics {
  const m = s.nodes.find((n) => n.nodeId === id);
  if (m === undefined) throw new Error(`no metrics for ${id}`);
  return m;
}

function settled(topology: Topology, traffic: Traffic, ticks = 300): Snapshot {
  return run(createSim(topology, { seed: 1 }), ticks, traffic).snapshots.at(
    -1,
  )!;
}

const behindCdn = (hitRate?: number): Topology => ({
  nodes: [
    node("cdn", cdn, 1, hitRate === undefined ? {} : { hitRate }),
    node("origin", origin),
  ],
  edges: [{ from: "cdn", to: "origin" }],
});

describe("cdn component defaults", () => {
  it("caches static requests only, at a sourced hit rate", () => {
    expect(cdn.cachedTypes).toEqual(["static"]);
    expect(cdn.hitRate).toBe(componentDefaults.cdn.hitRate?.value);
    expect(cdn.hitRate).toBeGreaterThan(0.5);
  });

  it("answers a hit far faster than an app server ships the file", () => {
    expect(cdn.serviceTimeMs).toBeLessThan(
      serviceTimeFor(node("app", server), "static"),
    );
  });

  it("bills per request, not per hour", () => {
    expect(cdn.costPerInstanceHour).toBe(0);
    expect(cdn.costPerMillionRequests).toBeGreaterThan(0);
  });

  it("ships a static file in an app server far faster than it renders a page", () => {
    const app = node("app", server);
    expect(serviceTimeFor(app, "static")).toBeLessThan(
      serviceTimeFor(app, "read") / 10,
    );
  });
});

describe("cdn offload", () => {
  it("answers h of the static requests at the edge and forwards the misses", () => {
    const h = 0.9;
    const s = settled(behindCdn(h), [{ to: "cdn", rates: { static: 200 } }]);
    const c = metrics(s, "cdn");
    expect(c.completedRate).toBeCloseTo(h * 200, 6);
    expect(metrics(s, "origin").arrivalRate).toBeCloseTo((1 - h) * 200, 6);
    expect(s.totals.throughput).toBeCloseTo(200, 6);
  });

  it("forwards every read and write: it caches only static requests", () => {
    const s = settled(behindCdn(), [
      { to: "cdn", rates: { read: 30, write: 10, static: 100 } },
    ]);
    const hit = cdn.hitRate ?? 0;
    expect(metrics(s, "origin").arrivalRate).toBeCloseTo(
      30 + 10 + (1 - hit) * 100,
      6,
    );
    expect(metrics(s, "cdn").completedRate).toBeCloseTo(hit * 100, 6);
  });

  it("waits on the origin only for misses: D = miss share × R_origin", () => {
    const h = 0.8;
    const s = settled(behindCdn(h), [{ to: "cdn", rates: { static: 50 } }]);
    const o = metrics(s, "origin");
    const c = metrics(s, "cdn");
    expect(c.downstreamMs).toBeCloseTo((1 - h) * o.responseMs, 6);
    // End to end: hits take the edge's time, misses add the origin's.
    expect(s.totals.p50Ms).toBeCloseTo(
      h * cdn.serviceTimeMs + (1 - h) * (cdn.serviceTimeMs + o.p50Ms!),
      1,
    );
  });

  it("costs its requests at the per-million price, hits and misses alike", () => {
    const s = settled(behindCdn(0.5), [{ to: "cdn", rates: { static: 100 } }]);
    const perHour = (100 * 3_600 * (cdn.costPerMillionRequests ?? 0)) / 1e6;
    expect(metrics(s, "cdn").costPerHour).toBeCloseTo(perHour, 9);
  });

  it("takes the static load off an app server's threads", () => {
    const app = node("app", server);
    const pages = 2; // reads/s
    const files = 100; // static/s
    const traffic: Traffic = [
      { to: "app", rates: { read: pages } },
      { to: "edge", rates: { static: files } },
    ];
    const direct: Topology = {
      nodes: [node("edge", origin), app],
      edges: [{ from: "edge", to: "app" }],
    };
    const withCdn: Topology = {
      nodes: [node("edge", cdn), app],
      edges: [{ from: "edge", to: "app" }],
    };
    const threads = server.concurrencyPerInstance;
    const busy = (staticRate: number) =>
      (pages * serviceTimeFor(app, "read") +
        staticRate * serviceTimeFor(app, "static")) /
      1_000 /
      threads;
    const hit = cdn.hitRate ?? 0;
    const without = metrics(settled(direct, traffic), "app").utilization;
    const behind = metrics(settled(withCdn, traffic), "app").utilization;
    expect(without).toBeCloseTo(busy(files), 2);
    expect(behind).toBeCloseTo(busy((1 - hit) * files), 2);
    expect(behind).toBeLessThan(without);
  });
});
