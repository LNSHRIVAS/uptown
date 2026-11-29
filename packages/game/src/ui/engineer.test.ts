// The engineer panel's content from snapshots: the "what's happening here"
// line, the metric rows and the sparklines. Fixtures are made-up metrics;
// missing-index-player.test.ts checks the same functions on a real run.
import type { NodeMetrics, Snapshot } from "@uptown/sim";
import { describe, expect, it } from "vitest";
import type { DataCenterMap, NodeState } from "../worker-api";
import {
  metricRows,
  nodeInsight,
  slowestDownstream,
  sparkMax,
  sparkPath,
  sparkSeries,
  type SystemView,
} from "./engineer";

function metrics(id: string, m: Partial<NodeMetrics> = {}): NodeMetrics {
  return {
    nodeId: id,
    down: false,
    arrivalRate: 10,
    servedRate: 10,
    completedRate: 0,
    errorRate: 0,
    jobErrorRate: 0,
    jobCompletedRate: 0,
    enqueuedRate: 0,
    oldestMessageAgeMs: 0,
    wastedRate: 0,
    downstreamErrorRate: 0,
    utilization: 0.3,
    queueDepth: 0,
    p50Ms: 50,
    p99Ms: 120,
    costPerHour: 0.1,
    downstreamMs: 0,
    effectiveServiceMs: 50,
    responseMs: 50,
    inCall: 0,
    ...m,
  };
}

function state(
  id: string,
  kind: string,
  s: Partial<NodeState> = {},
): NodeState {
  return {
    id,
    component: kind,
    kind,
    instances: 1,
    down: false,
    offline: false,
    indexed: false,
    dropStale: false,
    canIndex: false,
    canDropStale: kind === "server",
    hitRate: null,
    hitRateRange: null,
    cachedTypes: ["read"],
    failOpen: false,
    aside: false,
    broker: false,
    ...s,
  };
}

// app → cache (cache-aside) → db, the cache-and-database shape.
const map: DataCenterMap = {
  nodes: [
    { id: "app", kind: "server", name: "App", position: null },
    { id: "cache", kind: "cache", name: "Cache", position: null },
    { id: "db", kind: "database", name: "DB", position: null },
  ],
  edges: [
    { from: "app", to: "cache", mode: "sync", filter: null },
    { from: "cache", to: "db", mode: "sync", filter: null },
  ],
  entries: ["app"],
};
const states = [
  state("app", "server"),
  state("cache", "cache", { hitRate: 0.93, aside: true, failOpen: true }),
  state("db", "database"),
];

function view(
  nodes: NodeMetrics[],
  rates: Record<string, number> = {},
): SystemView {
  const snapshot = {
    tick: 1,
    timeSeconds: 0.1,
    nodes,
    edges: map.edges.map((e) => ({
      from: e.from,
      to: e.to,
      liveRate: rates[`${e.from}→${e.to}`] ?? 10,
      jobRate: 0,
      abandonedRate: 0,
    })),
    totals: {} as Snapshot["totals"],
  } as Snapshot;
  return { snapshot, nodes: states, map };
}

const app = states[0]!;
const cache = states[1]!;
const db = states[2]!;

describe("what's happening here", () => {
  it("a busy app waiting on the database names the database, through the cache", () => {
    // The app holds threads 400 of its 450 ms; the cache's own lookup is
    // 1 ms of its 300 ms response: the time is the database's.
    const m = metrics("app", {
      utilization: 0.95,
      downstreamMs: 400,
      effectiveServiceMs: 450,
    });
    const v = view([
      m,
      metrics("cache", { effectiveServiceMs: 1, responseMs: 300 }),
      metrics("db", { responseMs: 4_000 }),
    ]);
    expect(slowestDownstream("app", v)?.id).toBe("db");
    const i = nodeInsight(app, m, v);
    expect(i.text).toBe(
      "Threads are waiting on the database: calls to db take 4.00 s.",
    );
    expect(i.tone).toBe("warn");
  });

  it("stops at the cache when its own lookup is what takes the time", () => {
    const v = view([
      metrics("app"),
      metrics("cache", { effectiveServiceMs: 200, responseMs: 210 }),
      metrics("db"),
    ]);
    expect(slowestDownstream("app", v)?.id).toBe("cache");
  });

  it("the same wait at light load is healthy", () => {
    const m = metrics("app", { downstreamMs: 400, effectiveServiceMs: 450 });
    const v = view([
      m,
      metrics("cache", { effectiveServiceMs: 1, responseMs: 300 }),
      metrics("db"),
    ]);
    expect(nodeInsight(app, m, v)).toEqual({
      text: "Healthy: most of each request is spent waiting on the database.",
      tone: "ok",
    });
  });

  it("a down cache is skipped, not failing", () => {
    const m = metrics("cache", { down: true });
    expect(nodeInsight(cache, m, view([m]))).toEqual({
      text: "Turned off: its callers skip it and go to the database directly.",
      tone: "warn",
    });
  });

  it("a down server fails what reaches it; 0 instances says so", () => {
    const m = metrics("db", { down: true, errorRate: 10 });
    expect(nodeInsight(db, m, view([m])).tone).toBe("bad");
    expect(
      nodeInsight({ ...db, instances: 0, offline: true }, m, view([m])).text,
    ).toMatch(/^No instances running/);
  });

  it("an unindexed, busy database suggests the index; indexed, it does not", () => {
    const m = metrics("db", { utilization: 0.9 });
    const unindexed = { ...db, canIndex: true };
    expect(nodeInsight(unindexed, m, view([m])).text).toMatch(/an index would/);
    expect(
      nodeInsight({ ...unindexed, indexed: true }, m, view([m])).text,
    ).toMatch(/^Busy \(90%\)/);
  });

  it("overloaded, failing and wasting each say so", () => {
    const over = metrics("db", { utilization: 1.4, errorRate: 3 });
    expect(nodeInsight(db, over, view([over]))).toEqual({
      text: "Overloaded: more arrives than it can serve, so the line grows, and 3.00 req/s fail here.",
      tone: "bad",
    });
    const failing = metrics("db", { errorRate: 2 });
    expect(nodeInsight(db, failing, view([failing])).tone).toBe("bad");
    const wasting = metrics("db", { wastedRate: 4 });
    expect(nodeInsight(db, wasting, view([wasting])).text).toMatch(
      /already gave up/,
    );
  });

  it("a healthy cache says how much it answers itself", () => {
    const m = metrics("cache", { completedRate: 9.3 });
    expect(nodeInsight(cache, m, view([m])).text).toBe(
      "Answers 93% of reads itself; misses go on to the database.",
    );
  });

  it("a broker says how far behind its consumers are", () => {
    const broker = state("q", "queue", { broker: true });
    const behind = metrics("q", {
      queueDepth: 500,
      oldestMessageAgeMs: 45_000,
    });
    expect(nodeInsight(broker, behind, view([behind])).text).toBe(
      "Messages are piling up: the consumers are 45 s behind.",
    );
    const flowing = metrics("q", { queueDepth: 2, oldestMessageAgeMs: 300 });
    expect(nodeInsight(broker, flowing, view([flowing])).tone).toBe("ok");
  });

  it("quiet, healthy, and no data yet", () => {
    const idle = metrics("db", { arrivalRate: 0, servedRate: 0 });
    expect(nodeInsight(db, idle, view([idle])).text).toBe(
      "Quiet: nothing is arriving.",
    );
    const ok = metrics("db");
    expect(nodeInsight(db, ok, view([ok])).text).toBe(
      "Healthy: plenty of room (30% busy).",
    );
    expect(nodeInsight(db, undefined, view([])).text).toMatch(/No data yet/);
  });
});

describe("metric rows", () => {
  it("pair a plain label with the technical name", () => {
    const rows = metricRows(db, metrics("db", { queueDepth: 12 }));
    expect(rows.find((r) => r.tech === "queue depth")).toEqual({
      label: "Waiting in line",
      tech: "queue depth",
      value: "12",
      tone: "warn",
    });
    expect(rows.map((r) => r.tech)).toContain("latency p99");
  });

  it("a cache shows its own lookup apart from the response with misses", () => {
    const rows = metricRows(
      cache,
      metrics("cache", { p50Ms: 0.7, effectiveServiceMs: 0.7, responseMs: 21 }),
    );
    const byTech = new Map(rows.map((r) => [r.tech, r]));
    expect(byTech.get("lookup time p50")).toMatchObject({
      label: "Own lookup",
      value: "0.7 ms",
    });
    expect(byTech.get("response time R")).toMatchObject({
      label: "Response with misses",
      value: "21 ms",
    });
    expect(byTech.has("latency p50")).toBe(false);
  });

  it("utilization past 100% reads as overloaded, never a number", () => {
    const row = metricRows(db, metrics("db", { utilization: 5.85 }))[0]!;
    expect(row).toMatchObject({
      tech: "utilization",
      value: "overloaded",
      tone: "bad",
    });
  });

  it("call rows appear only for a node that waits on calls", () => {
    expect(
      metricRows(db, metrics("db")).some((r) => r.tech === "downstream time D"),
    ).toBe(false);
    expect(
      metricRows(app, metrics("app", { downstreamMs: 30, inCall: 2 })).some(
        (r) => r.tech === "downstream time D",
      ),
    ).toBe(true);
  });
});

describe("sparklines", () => {
  it("draws the newest value at the right edge, scaled to max", () => {
    expect(sparkPath([0, 1], 3, 100, 20, 1)).toBe("M50.0 20.0L100.0 0.0");
  });

  it("breaks the line where there is no data", () => {
    expect(sparkPath([1, null, 1], 3, 100, 20, 2)).toBe("M0.0 10.0M100.0 10.0");
  });

  it("clamps values above max, and draws nothing without data", () => {
    expect(sparkPath([5], 1, 100, 20, 1)).toBe("M0.0 0.0");
    expect(sparkPath([], 60, 100, 20, 1)).toBe("");
    expect(sparkMax([null, 3, 0.5], 1)).toBe(3);
    expect(sparkMax([0.2], 1)).toBe(1);
  });

  it("takes one node's series from the history", () => {
    const s = sparkSeries(
      [
        {
          timeSeconds: 1,
          nodes: { db: { utilization: 0.5, p99Ms: null, errorRate: 1 } },
        },
        { timeSeconds: 2, nodes: {} },
      ],
      "db",
    );
    expect(s).toEqual({
      utilization: [0.5, 0],
      p99Ms: [null, null],
      errorRate: [1, 0],
    });
  });
});
