import type { NodeMetrics, Snapshot } from "@uptown/sim";
import { describe, expect, it } from "vitest";
import { heatColor } from "../visuals";
import { townTheme } from "./townTheme";
import {
  crowdSize,
  dataCenterLook,
  loadingShare,
  serviceLook,
  serviceStats,
  smoothstep,
  successIcon,
  visitOutcome,
  waitingCitizens,
  walkerRate,
} from "./townVisuals";

function node(id: string, m: Partial<NodeMetrics> = {}): NodeMetrics {
  return {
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
    ...m,
  };
}

function snapshot(
  nodes: NodeMetrics[],
  totals: Partial<Snapshot["totals"]> = {},
): Snapshot {
  return {
    tick: 1,
    timeSeconds: 0.1,
    nodes,
    edges: [],
    totals: {
      offeredRate: 0,
      throughput: 0,
      errorRate: 0,
      errorFraction: 0,
      p50Ms: null,
      p99Ms: null,
      costPerHour: 0,
      costPerMonth: 0,
      jobs: {
        enqueuedRate: 0,
        completedRate: 0,
        errorRate: 0,
        inSystem: 0,
        oldestMessageAgeMs: 0,
      },
      ...totals,
    },
  } as Snapshot;
}

describe("serviceStats", () => {
  it("reads a service from its entry node: rate, mean response and failures", () => {
    const s = snapshot(
      [
        node("lb", {
          arrivalRate: 35,
          responseMs: 1500,
          errorRate: 1,
          downstreamErrorRate: 6,
          p50Ms: 1400,
          p99Ms: 1600,
        }),
        node("app", { arrivalRate: 35, errorRate: 6 }),
      ],
      { p50Ms: 1200, p99Ms: 4000 },
    );
    const many = serviceStats(s, "lb", false);
    expect(many.arrivalRate).toBe(35);
    expect(many.meanMs).toBe(1500);
    // Failed at the entry and further down, as a share of its arrivals.
    expect(many.errorShare).toBeCloseTo(7 / 35);
    // With several services, the entry's own percentiles.
    expect(many.p50Ms).toBe(1400);
    expect(many.p99Ms).toBe(1600);
    // The town's only service: the system's end-to-end percentiles.
    const only = serviceStats(s, "lb", true);
    expect(only.p50Ms).toBe(1200);
    expect(only.p99Ms).toBe(4000);
  });

  it("is quiet before the first snapshot and for an unknown entry", () => {
    expect(serviceStats(null, "lb", true).arrivalRate).toBe(0);
    expect(serviceStats(snapshot([]), "lb", true).errorShare).toBe(0);
  });

  it("never reports more than all of a service failing", () => {
    const s = snapshot([node("lb", { arrivalRate: 2, errorRate: 3 })]);
    expect(serviceStats(s, "lb", true).errorShare).toBe(1);
  });
});

describe("waiting citizens and the crowd outside", () => {
  it("follows Little's law: arrival rate × mean time in the service", () => {
    const base = { p50Ms: null, p99Ms: null, errorShare: 0 };
    expect(
      waitingCitizens({ ...base, arrivalRate: 35, meanMs: 200 }),
    ).toBeCloseTo(7);
    expect(
      waitingCitizens({ ...base, arrivalRate: 35, meanMs: 2000 }),
    ).toBeCloseTo(70);
    // Twice the wait at the same rate: twice the people waiting.
    expect(
      waitingCitizens({ ...base, arrivalRate: 10, meanMs: 800 }),
    ).toBeCloseTo(
      2 * waitingCitizens({ ...base, arrivalRate: 10, meanMs: 400 }),
    );
  });

  it("shows nobody outside while the shop holds everyone waiting", () => {
    expect(crowdSize(0)).toBe(0);
    expect(crowdSize(townTheme.crowd.inside)).toBe(0);
    expect(crowdSize(townTheme.crowd.inside + 1)).toBeCloseTo(
      townTheme.crowd.perDoubling,
    );
  });

  it("grows with the log of the people waiting and stops at the cap", () => {
    const a = crowdSize(20);
    const b = crowdSize(40);
    const c = crowdSize(80);
    expect(b).toBeGreaterThan(a);
    expect(c).toBeGreaterThan(b);
    // Log scale: each doubling of the people outside adds the same few figures.
    const inside = townTheme.crowd.inside;
    expect(crowdSize(inside + 7) - crowdSize(inside + 3)).toBeCloseTo(
      townTheme.crowd.perDoubling,
    );
    expect(crowdSize(1e6)).toBe(townTheme.crowd.max.high);
    expect(crowdSize(1e6, "low")).toBe(townTheme.crowd.max.low);
  });
});

describe("walkerRate", () => {
  it("samples the offered traffic on a log scale, capped", () => {
    expect(walkerRate(0)).toBe(0);
    expect(walkerRate(15)).toBeCloseTo(4 * townTheme.walkers.perDoubling);
    expect(walkerRate(35)).toBeGreaterThan(walkerRate(15));
    expect(walkerRate(1e9)).toBe(townTheme.walkers.maxPerSecond);
  });

  it("sends fewer citizens out at low quality", () => {
    expect(walkerRate(35, "low")).toBeLessThan(walkerRate(35, "high"));
  });
});

describe("loadingShare", () => {
  it("shows no bubbles while the service is fast", () => {
    expect(loadingShare(200, 300)).toBe(0);
  });

  it("puts bubbles over at most about a quarter of the crowd when the median is slow", () => {
    const most = townTheme.loading.maxShare;
    expect(most).toBeGreaterThan(0.15);
    expect(most).toBeLessThanOrEqual(0.3);
    expect(loadingShare(townTheme.loading.slowMs, null)).toBe(most);
    expect(loadingShare(60_000, 60_000)).toBe(most);
    expect(loadingShare(1200, 1300)).toBeGreaterThan(0.2 * most);
    expect(loadingShare(1200, 1300)).toBeLessThan(most);
  });

  it("shows some bubbles for a slow tail alone, at most half as many", () => {
    const share = loadingShare(200, 10_000);
    expect(share).toBeGreaterThan(0);
    expect(share).toBeLessThanOrEqual(0.5 * townTheme.loading.maxShare);
  });

  it("shows none when nothing succeeds (those citizens leave under clouds)", () => {
    expect(loadingShare(null, null)).toBe(0);
  });

  it("rises monotonically with latency", () => {
    let last = -1;
    for (const ms of [100, 500, 900, 1500, 2000, 3000]) {
      const s = loadingShare(ms, ms * 2);
      expect(s).toBeGreaterThanOrEqual(last);
      last = s;
    }
    expect(smoothstep(0, 1, 0.5)).toBeCloseTo(0.5);
  });
});

describe("visit outcomes", () => {
  it("fails the share of citizens the service fails", () => {
    const n = 10_000;
    let errors = 0;
    for (let k = 0; k < n; k++)
      if (visitOutcome(0.28, (k + 0.5) / n) === "error") errors++;
    expect(errors / n).toBeCloseTo(0.28, 3);
    expect(visitOutcome(0, 0)).toBe("success");
    expect(visitOutcome(1, 0.999)).toBe("error");
  });

  it("gives a heart when fast and a check when slow", () => {
    expect(successIcon(250)).toBe("heart");
    expect(successIcon(5000)).toBe("check");
    expect(successIcon(null)).toBe("check");
  });
});

describe("dataCenterLook", () => {
  it("glows with the busiest node's heat", () => {
    const s = snapshot([
      node("app", { utilization: 0.3 }),
      node("db", { utilization: 0.9 }),
    ]);
    const look = dataCenterLook(s, 0);
    expect(look.warmth).toBeCloseTo(0.9);
    expect(look.windowColor).toEqual(heatColor(0.9));
    expect(look.overloaded).toBe(false);
    expect(look.roofLight).toBe(0);
    const calm = dataCenterLook(
      snapshot([node("db", { utilization: 0.1 })]),
      0,
    );
    expect(calm.windowIntensity).toBeLessThan(look.windowIntensity);
  });

  it("pulses the red roof light while something inside is overloaded", () => {
    const s = snapshot([node("app", { utilization: 1.38 })]);
    const a = dataCenterLook(s, 0);
    const b = dataCenterLook(s, townTheme.dataCenter.roofPulseMs / 2);
    expect(a.overloaded).toBe(true);
    expect(a.warmth).toBe(1);
    expect(a.roofLight).toBeCloseTo(1);
    expect(b.roofLight).toBeCloseTo(0.25);
    // Reduced motion: lit, steady.
    expect(
      dataCenterLook(s, townTheme.dataCenter.roofPulseMs / 2, true).roofLight,
    ).toBe(1);
  });

  it("ignores nodes that are down, and is dark with nothing to show", () => {
    const s = snapshot([node("app", { utilization: 3, down: true })]);
    expect(dataCenterLook(s, 0).overloaded).toBe(false);
    expect(dataCenterLook(null, 0).warmth).toBe(0);
  });
});

describe("serviceLook", () => {
  it("puts the mappings together for one service", () => {
    const s = snapshot(
      [
        node("lb", {
          arrivalRate: 35,
          responseMs: 14_000,
          downstreamErrorRate: 9.8,
        }),
      ],
      { p50Ms: 20_000, p99Ms: 30_000 },
    );
    const look = serviceLook(s, "lb", true);
    expect(look.waiting).toBeCloseTo(490);
    expect(look.crowd).toBe(townTheme.crowd.max.high);
    expect(look.loading).toBe(townTheme.loading.maxShare);
    expect(look.icon).toBe("check");
    expect(look.stats.errorShare).toBeCloseTo(0.28);
  });
});
