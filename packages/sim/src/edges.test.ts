// Snapshot.edges: what each edge carried, by class. Reporting only, so the
// tests check it agrees with what the nodes saw arrive.

import cascadeCacheDown from "@uptown/content/scenarios/database-cascade-cache-down.json";
import cascadeCacheExport from "@uptown/content/scenarios/database-cascade-cache-export.json";
import withCdn from "@uptown/content/scenarios/cdn-static-with-cdn.json";
import rackTimeout from "@uptown/content/scenarios/uploads-sync-rack-timeout.json";
import uploadsQueue from "@uptown/content/scenarios/uploads-queue.json";
import uploadsSync from "@uptown/content/scenarios/uploads-sync.json";
import missingIndex from "@uptown/content/scenarios/missing-index.json";
import threeServers from "@uptown/content/scenarios/load-balancer-three-servers.json";
import { describe, expect, it } from "vitest";
import { parseScenario, runScenario } from "./scenario";
import type { EdgeMetrics, Snapshot } from "./types";

function secondsOf(json: unknown): Snapshot[] {
  const seconds: Snapshot[] = [];
  runScenario(parseScenario(json), (s) => seconds.push(s));
  return seconds;
}

const total = (e: EdgeMetrics) => e.liveRate + e.jobRate + e.abandonedRate;
const edge = (s: Snapshot, from: string, to: string) =>
  s.edges.find((e) => e.from === from && e.to === to)!;

describe("edge flows", () => {
  // A broker, async edges, a cache (up, down and slow), a CDN, abandoned
  // load with and without rack-timeout, and a load balancer.
  const cases: [string, unknown][] = [
    ["uploads-queue", uploadsQueue],
    ["uploads-sync", uploadsSync],
    ["uploads-sync-rack-timeout", rackTimeout],
    ["missing-index", missingIndex],
    ["database-cascade-cache-down", cascadeCacheDown],
    ["database-cascade-cache-export", cascadeCacheExport],
    ["cdn-static-with-cdn", withCdn],
    ["load-balancer-three-servers", threeServers],
  ];

  it.each(cases)(
    "%s: every node's arrivals are its inbound edges' flows",
    (_, json) => {
      const scenario = parseScenario(json);
      const entries = new Set(scenario.clients.map((c) => c.to));
      const seconds = secondsOf(json);
      for (const s of seconds.filter((_, i) => i % 7 === 0)) {
        expect(s.edges).toHaveLength(scenario.topology.edges.length);
        for (const n of s.nodes) {
          if (entries.has(n.nodeId)) continue;
          const inbound = s.edges
            .filter((e) => e.to === n.nodeId)
            .reduce((sum, e) => sum + total(e), 0);
          expect(inbound).toBeCloseTo(n.arrivalRate, 6);
        }
        for (const e of s.edges) {
          expect(e.liveRate).toBeGreaterThanOrEqual(0);
          expect(e.jobRate).toBeGreaterThanOrEqual(0);
          expect(e.abandonedRate).toBeGreaterThanOrEqual(0);
        }
      }
    },
  );

  it("an async edge and a broker's deliveries carry jobs, never live requests", () => {
    const s = secondsOf(uploadsQueue).at(-1)!;
    const scenario = parseScenario(uploadsQueue);
    const brokers = new Set(
      scenario.topology.nodes.filter((n) => n.spec.broker).map((n) => n.id),
    );
    const decoupled = scenario.topology.edges.filter(
      (e) => e.mode === "async" || brokers.has(e.from),
    );
    expect(decoupled.length).toBeGreaterThan(0);
    for (const e of decoupled) {
      const m = edge(s, e.from, e.to);
      expect(m.liveRate).toBe(0);
      expect(m.jobRate).toBeGreaterThan(0);
    }
  });

  it("calls abandoned by a timed-out caller show as abandoned load on its edges", () => {
    const seconds = secondsOf(uploadsSync);
    const wasted = seconds.find((s) => s.nodes.some((n) => n.wastedRate > 0));
    expect(wasted).toBeDefined();
    expect(wasted!.edges.some((e) => e.abandonedRate > 0)).toBe(true);
  });

  it("follows the database's load in missing-index: the app sends it every request it serves", () => {
    const seconds = secondsOf(missingIndex);
    for (const t of [50, 100, 200]) {
      const s = seconds[t - 1]!;
      const app = s.nodes.find((n) => n.nodeId === "app")!;
      expect(edge(s, "app", "db").liveRate).toBeCloseTo(
        app.servedRate - app.completedRate,
        6,
      );
    }
  });

  it("a load balancer sends nothing along the edge to a down target", () => {
    const scenario = parseScenario(threeServers);
    const lb = scenario.topology.nodes.find(
      (n) => n.spec.healthChecks === true,
    )!;
    const target = scenario.topology.edges.find((e) => e.from === lb.id)!.to;
    const down = {
      ...threeServers,
      events: [{ atSeconds: 1, node: target, down: true }],
    };
    const s = secondsOf(down).at(-1)!;
    expect(total(edge(s, lb.id, target))).toBe(0);
    const others = s.edges.filter((e) => e.from === lb.id && e.to !== target);
    expect(others.some((e) => e.liveRate > 0)).toBe(true);
  });
});
