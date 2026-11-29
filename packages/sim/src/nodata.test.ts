// Latency when nothing succeeds. A percentile is a statement about
// requests that succeeded; when (next to) none do, a node or the system
// reports "no data" (null), never a number from the queue model.

import { simDefaults } from "@uptown/content";
import uploadsSync from "@uptown/content/scenarios/uploads-sync.json";
import { describe, expect, it } from "vitest";
import { createSim, run } from "./engine";
import { reportRow } from "./report";
import { parseScenario, runScenario } from "./scenario";
import type {
  ComponentSpec,
  NodeInstance,
  NodeMetrics,
  Snapshot,
  Topology,
  Traffic,
} from "./types";

// Test fixtures, not defaults: real component numbers live in @uptown/content.
const server: ComponentSpec = {
  id: "server",
  name: "Server",
  concurrencyPerInstance: 2, // 2 × 1000 / 100 ms = 20 req/s
  serviceTimeMs: 100,
  costPerInstanceHour: 0.05,
  queueCapacity: 50,
  timeoutMs: 1_000,
};

const node = (
  id: string,
  spec: ComponentSpec,
  extra: Partial<NodeInstance> = {},
): NodeInstance => ({ id, spec, instances: 1, ...extra });

function metrics(s: Snapshot, id: string): NodeMetrics {
  const m = s.nodes.find((n) => n.nodeId === id);
  if (m === undefined) throw new Error(`no metrics for ${id}`);
  return m;
}

const into = (to: string, read: number): Traffic => [
  { to, rates: { read, write: 0, static: 0 } },
];

const last = (topology: Topology, traffic: Traffic, ticks = 600) =>
  run(createSim(topology, { seed: 1 }), ticks, traffic).snapshots.at(-1)!;

describe("latency when nothing succeeds", () => {
  it("is no data for a node that is down, and for the system", () => {
    const s = last(
      { nodes: [node("a", server, { down: true })], edges: [] },
      into("a", 5),
    );
    expect(metrics(s, "a").p50Ms).toBeNull();
    expect(metrics(s, "a").p99Ms).toBeNull();
    expect(s.totals.throughput).toBe(0);
    expect(s.totals.p50Ms).toBeNull();
    expect(s.totals.p99Ms).toBeNull();
  });

  it("is no data once goodput has collapsed: every request times out", () => {
    // 60 req/s into 20 req/s of capacity: the queue fills and its wait,
    // ~2.5 s, passes the 1 s timeout.
    const s = last({ nodes: [node("a", server)], edges: [] }, into("a", 60));
    const a = metrics(s, "a");
    expect(a.servedRate).toBeLessThan(simDefaults.minMeasuredRate.value);
    expect(a.p50Ms).toBeNull();
    expect(a.p99Ms).toBeNull();
    expect(s.totals.p50Ms).toBeNull();
    expect(s.totals.p99Ms).toBeNull();
  });

  it("is no data for an idle node, which served nobody", () => {
    const s = last(
      {
        nodes: [node("a", server), node("b", server)],
        edges: [{ from: "a", to: "b", filter: "write" }],
      },
      into("a", 5),
    );
    expect(metrics(s, "b").arrivalRate).toBe(0);
    expect(metrics(s, "b").p99Ms).toBeNull();
    // The node that did serve reports its latency.
    expect(metrics(s, "a").p50Ms).toBeGreaterThan(server.serviceTimeMs - 1);
    expect(s.totals.p99Ms).not.toBeNull();
  });

  it("is a number again as soon as requests succeed", () => {
    const s = last({ nodes: [node("a", server)], edges: [] }, into("a", 10));
    expect(metrics(s, "a").p50Ms).toBeGreaterThan(server.serviceTimeMs - 1);
    expect(s.totals.p50Ms).toBeGreaterThan(server.serviceTimeMs - 1);
  });

  it("ignores a path that only a numerical trickle completes along", () => {
    // Behind a cache, misses wait 2 s on the database against the app's
    // 1 s timeout, so none succeed; the first ticks' requests still drain
    // out of the database's queue at ~1e-8 req/s for a long while. The
    // system's worst path must not be that one.
    const cache: ComponentSpec = {
      ...server,
      id: "cache",
      concurrencyPerInstance: 50,
      serviceTimeMs: 0.5,
      hitRate: 0.9,
      failOpen: true,
      aside: true,
    };
    const db: ComponentSpec = {
      ...server,
      id: "db",
      concurrencyPerInstance: 400,
      serviceTimeMs: 2_000,
      timeoutMs: 30_000,
    };
    const app: ComponentSpec = {
      ...server,
      concurrencyPerInstance: 200,
      serviceTimeMs: 50,
    };
    const s = last(
      {
        nodes: [node("app", app), node("cache", cache), node("db", db)],
        edges: [
          { from: "app", to: "cache" },
          { from: "cache", to: "db" },
        ],
      },
      [{ to: "app", rates: { read: 18, write: 2, static: 0 } }],
      300,
    );
    expect(metrics(s, "db").servedRate).toBeGreaterThan(0);
    expect(metrics(s, "db").p99Ms).toBeNull();
    expect(s.totals.p99Ms).toBeLessThan(app.timeoutMs);
  });
});

describe("uploads-sync during the outage", () => {
  const seconds: Snapshot[] = [];
  runScenario(parseScenario(uploadsSync), (s) => seconds.push(s));

  it("reports no latency at 60–90 s, when nothing succeeds", () => {
    for (const s of seconds.slice(59, 90)) {
      expect(s.totals.throughput).toBeLessThan(
        simDefaults.minMeasuredRate.value,
      );
      expect(s.totals.p50Ms).toBeNull();
      expect(s.totals.p99Ms).toBeNull();
      expect(metrics(s, "app").p50Ms).toBeNull();
      // The resizers are busy, but only on uploads nobody waits for.
      expect(metrics(s, "resizer").utilization).toBeGreaterThan(0.8);
      expect(metrics(s, "resizer").p99Ms).toBeNull();
    }
  });

  it("shows — in the CLI for p50 and p99 then, and numbers when calm", () => {
    const cells = (s: Snapshot) =>
      reportRow(s).split("│")[0]!.trim().split(/\s+/);
    // t s, offered, ok/s, err/s, err%, p50, p99, $/month
    const outage = cells(seconds[69]!);
    expect(outage[5]).toBe("—");
    expect(outage[6]).toBe("—");
    const calm = cells(seconds[9]!);
    expect(Number(calm[5])).toBeGreaterThan(0);
    expect(Number(calm[6])).toBeGreaterThan(0);
  });
});
