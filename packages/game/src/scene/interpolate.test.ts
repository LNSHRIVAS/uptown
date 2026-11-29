import type { NodeMetrics, Snapshot } from "@uptown/sim";
import { describe, expect, it } from "vitest";
import { blendFactor, blendSnapshots } from "./interpolate";
import { theme } from "./theme";

const node = (id: string, over: Partial<NodeMetrics>): NodeMetrics => ({
  nodeId: id,
  down: false,
  arrivalRate: 0,
  servedRate: 0,
  completedRate: 0,
  errorRate: 0,
  jobErrorRate: 0,
  jobCompletedRate: 0,
  enqueuedRate: 0,
  oldestMessageAgeMs: 0,
  wastedRate: 0,
  downstreamErrorRate: 0,
  utilization: 0,
  queueDepth: 0,
  p50Ms: null,
  p99Ms: null,
  costPerHour: 0,
  downstreamMs: 0,
  effectiveServiceMs: 0,
  responseMs: 0,
  inCall: 0,
  ...over,
});

const snap = (
  tick: number,
  n: Partial<NodeMetrics>,
  p99Ms: number | null,
  liveRate: number,
): Snapshot => ({
  tick,
  timeSeconds: tick / 10,
  nodes: [node("app", n)],
  edges: [{ from: "lb", to: "app", liveRate, jobRate: 0, abandonedRate: 0 }],
  totals: {
    offeredRate: 10,
    throughput: 10,
    errorRate: 0,
    errorFraction: 0,
    p50Ms: p99Ms,
    p99Ms,
    costPerHour: 1,
    costPerMonth: 730,
    jobs: {
      enqueuedRate: 0,
      completedRate: 0,
      errorRate: 0,
      inSystem: 0,
      oldestMessageAgeMs: 0,
    },
  },
});

describe("blend factor", () => {
  it("runs from 0 at the newest frame's arrival to 1 one interval later", () => {
    expect(blendFactor(1000, 900, 1000)).toBe(0);
    expect(blendFactor(1050, 900, 1000)).toBeCloseTo(0.5);
    expect(blendFactor(1100, 900, 1000)).toBe(1);
    expect(blendFactor(5000, 900, 1000)).toBe(1);
  });

  it("shows the newest as it is with nothing before it, or after a long gap", () => {
    expect(blendFactor(1000, null, 1000)).toBe(1);
    const gap = theme.timings.maxInterpolationMs + 1;
    expect(blendFactor(1000, 1000 - gap, 1000)).toBe(1);
  });

  it("moves smoothly at 60 fps: no step bigger than one render's share", () => {
    // Frames every 100 ms, renders every 16.7 ms.
    let last = 0;
    for (let now = 1000; now <= 1100; now += 1000 / 60) {
      const k = blendFactor(now, 900, 1000);
      expect(k - last).toBeLessThanOrEqual(1 / 6 + 1e-9);
      last = k;
    }
  });
});

describe("blending snapshots", () => {
  const a = snap(10, { utilization: 0.4, queueDepth: 0, p99Ms: 100 }, 100, 10);
  const b = snap(11, { utilization: 1.2, queueDepth: 40, p99Ms: 300 }, 300, 30);

  it("blends rates, levels and latencies", () => {
    const m = blendSnapshots(a, b, 0.25);
    expect(m.nodes[0]!.utilization).toBeCloseTo(0.6);
    expect(m.nodes[0]!.queueDepth).toBeCloseTo(10);
    expect(m.nodes[0]!.p99Ms).toBeCloseTo(150);
    expect(m.edges[0]!.liveRate).toBeCloseTo(15);
    expect(m.totals.p99Ms).toBeCloseTo(150);
    expect(m.tick).toBe(11);
  });

  it("is the older snapshot at 0 and the newer at 1", () => {
    expect(blendSnapshots(a, b, 0).nodes[0]!.utilization).toBeCloseTo(0.4);
    expect(blendSnapshots(a, b, 1)).toBe(b);
  });

  it("never blends to or from no data: null shows as the newer value", () => {
    const none = snap(12, { p99Ms: null }, null, 0);
    expect(blendSnapshots(b, none, 0.5).totals.p99Ms).toBeNull();
    expect(
      blendSnapshots(none, snap(13, { p99Ms: 80 }, 80, 0), 0.5).totals.p99Ms,
    ).toBe(80);
  });

  it("shows the newer one as it is after a restart or a new scenario", () => {
    expect(blendSnapshots(b, a, 0.5)).toBe(a);
    expect(blendSnapshots(null, a, 0.5)).toBe(a);
  });

  it("takes flags from the newer one", () => {
    const down = snap(11, { down: true }, null, 0);
    expect(blendSnapshots(a, down, 0.1).nodes[0]!.down).toBe(true);
  });
});
