// The sparklines' history: one sample per simulated second, the mean over
// its ticks, the last HISTORY_SECONDS kept.
import type { NodeMetrics, Snapshot } from "@uptown/sim";
import { describe, expect, it } from "vitest";
import { HISTORY_SECONDS } from "../worker-api";
import { addSnapshot, emptyHistory, type History } from "./history";

const TPS = 10;

function snap(
  tick: number,
  m: Partial<Pick<NodeMetrics, "utilization" | "p99Ms" | "errorRate">>,
): Snapshot {
  return {
    tick,
    timeSeconds: tick / TPS,
    nodes: [
      {
        nodeId: "app",
        utilization: m.utilization ?? 0,
        p99Ms: m.p99Ms === undefined ? 100 : m.p99Ms,
        errorRate: m.errorRate ?? 0,
      } as NodeMetrics,
    ],
    edges: [],
    totals: {} as Snapshot["totals"],
  };
}

function feed(ticks: number, at: (tick: number) => Snapshot): History {
  let h = emptyHistory;
  for (let t = 1; t <= ticks; t++) h = addSnapshot(h, at(t));
  return h;
}

describe("node history", () => {
  it("samples each simulated second as the mean of its ticks", () => {
    // Ticks 1–10 are second 1: utilization 0.1 … 1.0, mean 0.55.
    const h = feed(10, (t) => snap(t, { utilization: t / 10, errorRate: 2 }));
    expect(h.samples).toHaveLength(1);
    expect(h.samples[0]!.timeSeconds).toBe(1);
    expect(h.samples[0]!.nodes["app"]!.utilization).toBeCloseTo(0.55, 9);
    expect(h.samples[0]!.nodes["app"]!.errorRate).toBeCloseTo(2, 9);
  });

  it("does not post a second until its last tick has run", () => {
    expect(feed(9, (t) => snap(t, {})).samples).toHaveLength(0);
    expect(feed(19, (t) => snap(t, {})).samples).toHaveLength(1);
  });

  it("p99 is the mean over the ticks that had one; null when none did", () => {
    const h = feed(20, (t) =>
      snap(t, { p99Ms: t <= 10 ? null : t <= 15 ? 100 : 300 }),
    );
    expect(h.samples[0]!.nodes["app"]!.p99Ms).toBeNull();
    expect(h.samples[1]!.nodes["app"]!.p99Ms).toBeCloseTo(200, 9);
  });

  it("keeps only the last 60 simulated seconds", () => {
    const h = feed(100 * TPS, (t) => snap(t, { utilization: t }));
    expect(h.samples).toHaveLength(HISTORY_SECONDS);
    expect(h.samples[0]!.timeSeconds).toBe(41);
    expect(h.samples.at(-1)!.timeSeconds).toBe(100);
  });
});
