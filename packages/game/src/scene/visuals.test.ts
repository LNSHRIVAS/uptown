import type { NodeMetrics } from "@uptown/sim";
import { describe, expect, it } from "vitest";
import { theme } from "./theme";
import {
  ageText,
  cableTraffic,
  crowdCount,
  crowdSlot,
  heatColor,
  hexToRgb,
  logCount,
  nodeLook,
  nodeTooltip,
  packetSpeed,
  packetsOnCable,
  pathOf,
  pointAlong,
  puffCount,
  puffs,
  shelfCount,
  shelfSlot,
  slotOrder,
  utilizationText,
} from "./visuals";

const metrics = (over: Partial<NodeMetrics> = {}): NodeMetrics => ({
  nodeId: "n",
  down: false,
  arrivalRate: 10,
  servedRate: 10,
  completedRate: 10,
  errorRate: 0,
  jobErrorRate: 0,
  jobCompletedRate: 0,
  enqueuedRate: 0,
  oldestMessageAgeMs: 0,
  wastedRate: 0,
  downstreamErrorRate: 0,
  utilization: 0.5,
  queueDepth: 0,
  p50Ms: 100,
  p99Ms: 200,
  costPerHour: 0.1,
  downstreamMs: 0,
  effectiveServiceMs: 100,
  responseMs: 100,
  inCall: 0,
  ...over,
});

/** Red-ness: how much the red channel leads the others. */
const redness = (c: { r: number; g: number; b: number }) =>
  c.r - Math.max(c.g, c.b);

describe("utilization → heat", () => {
  it("warms from calm to red as utilization rises, and stops at 100%", () => {
    const us = [0, 0.25, 0.5, 0.75, 0.9, 1];
    const reds = us.map((u) => redness(heatColor(u)));
    for (let i = 1; i < reds.length; i++)
      expect(reds[i]!).toBeGreaterThanOrEqual(reds[i - 1]! - 1e-9);
    expect(heatColor(5.85)).toEqual(heatColor(1));
    expect(heatColor(1)).toEqual(hexToRgb(theme.heat.stops.at(-1)![1]));
    // Idle is cool, not red at all.
    expect(redness(heatColor(0))).toBeLessThan(0);
  });

  it("lights windows and glow more the busier the node is", () => {
    const calm = nodeLook(metrics({ utilization: 0.1 }), 0);
    const busy = nodeLook(metrics({ utilization: 0.9 }), 0);
    expect(busy.windowIntensity).toBeGreaterThan(calm.windowIntensity);
    expect(busy.glowOpacity).toBeGreaterThan(calm.glowOpacity);
    expect(calm.overloaded).toBe(false);
    expect(busy.roofLight).toBe(0);
  });

  it("is overloaded only past 100%, with a pulsing roof light", () => {
    expect(nodeLook(metrics({ utilization: 1 }), 0).overloaded).toBe(false);
    const ms = theme.heat.roofPulseMs;
    const lights = [0, ms / 4, ms / 2, (3 * ms) / 4].map(
      (t) => nodeLook(metrics({ utilization: 5.85 }), t).roofLight,
    );
    expect(Math.max(...lights)).toBeCloseTo(1);
    expect(Math.min(...lights)).toBeGreaterThan(0);
    expect(Math.max(...lights) - Math.min(...lights)).toBeGreaterThan(0.5);
    // Its glow is the hottest the ramp has: as hot as 100%, no hotter.
    expect(nodeLook(metrics({ utilization: 5.85 }), 0).glowColor).toEqual(
      heatColor(1),
    );
  });

  it("goes dark when the node is down or has no metrics yet", () => {
    for (const look of [
      nodeLook(metrics({ down: true, utilization: 2 }), 0),
      nodeLook(undefined, 0),
    ]) {
      expect(look.glowOpacity).toBe(0);
      expect(look.windowIntensity).toBe(0);
      expect(look.roofLight).toBe(0);
    }
  });

  it('says "overloaded" past 100%, never a number like 585%', () => {
    expect(utilizationText(0.856)).toBe("86%");
    expect(utilizationText(1)).toBe("100%");
    expect(utilizationText(5.85)).toBe("overloaded");
    expect(
      nodeTooltip(metrics({ utilization: 5.85 }), { broker: false }).join(" "),
    ).not.toMatch(/\d{3,}%/);
  });
});

describe("log scales", () => {
  it("grows by a step per doubling, capped, and is 0 for nothing", () => {
    expect(logCount(0, 1, 12)).toBe(0);
    expect(logCount(-3, 1, 12)).toBe(0);
    expect(logCount(1, 1, 12)).toBeCloseTo(1);
    expect(logCount(3, 1, 12)).toBeCloseTo(2);
    expect(logCount(7, 1, 12)).toBeCloseTo(3);
    expect(logCount(1e9, 1, 12)).toBe(12);
  });

  it("lines up a long crowd for a deep queue, capped, and none for an empty one", () => {
    expect(crowdCount(0)).toBe(0);
    expect(crowdCount(0.4)).toBe(0); // a steady queue that is mostly empty
    expect(crowdCount(1.5)).toBeCloseTo(theme.crowd.perDoubling);
    expect(crowdCount(511)).toBe(theme.crowd.max); // missing-index's app at 100 s
    expect(crowdCount(5)).toBeLessThan(crowdCount(50));
    expect(crowdCount(50)).toBeLessThan(crowdCount(500));
  });

  it("stands the crowd in a line up the flow, beside the cable", () => {
    const a = crowdSlot(0);
    const b = crowdSlot(1);
    expect(a.u).toBeLessThan(0);
    expect(b.u).toBeLessThan(a.u);
    expect(a.v).toBe(b.v);
    expect(a.v).not.toBe(0);
  });

  it("piles a broker's backlog on its shelves, bottom shelf first", () => {
    const s = theme.shelves;
    expect(shelfCount(0)).toBe(0);
    expect(shelfCount(1e7)).toBe(s.rows * s.perRow);
    expect(shelfSlot(0).y).toBeLessThan(shelfSlot(s.perRow).y);
    expect(shelfSlot(1).u).toBeGreaterThan(shelfSlot(0).u);
    expect(shelfSlot(s.perRow).u).toBeCloseTo(shelfSlot(0).u);
  });

  it("writes a message's age short", () => {
    expect(ageText(300)).toBe("<1 s");
    expect(ageText(42_000)).toBe("42 s");
    expect(ageText(210_000)).toBe("3.5 min");
    expect(ageText(4 * 86_400_000)).toBe("4.0 d");
  });
});

describe("traffic", () => {
  it("runs more packets on a busier cable, and none on an idle one", () => {
    const [idle, low, high] = cableTraffic([
      { liveRate: 0, jobRate: 0, abandonedRate: 0, responseMs: 10 },
      { liveRate: 2, jobRate: 0, abandonedRate: 0, responseMs: 10 },
      { liveRate: 200, jobRate: 0, abandonedRate: 0, responseMs: 10 },
    ]);
    expect(idle!.live + idle!.job + idle!.ghost).toBe(0);
    expect(high!.live).toBeGreaterThan(low!.live);
    expect(high!.live).toBeLessThanOrEqual(theme.traffic.perCable);
  });

  it("keeps jobs and wasted work apart from live requests", () => {
    const [c] = cableTraffic([
      { liveRate: 0, jobRate: 20, abandonedRate: 3, responseMs: 10 },
    ]);
    expect(c!.live).toBe(0);
    expect(c!.job).toBeGreaterThan(0);
    expect(c!.ghost).toBeGreaterThan(0);
  });

  it("never puts more packets on screen than the budget", () => {
    const many = Array.from({ length: 80 }, () => ({
      liveRate: 1e4,
      jobRate: 1e4,
      abandonedRate: 1e4,
      responseMs: 10,
    }));
    const shown = cableTraffic(many).reduce(
      (s, c) => s + Math.ceil(c.live) + Math.ceil(c.job) + Math.ceil(c.ghost),
      0,
    );
    expect(shown).toBeLessThanOrEqual(theme.traffic.maxPackets);
    expect(shown).toBeGreaterThan(theme.traffic.maxPackets / 2);
  });

  it("moves packets slower to a slower node", () => {
    expect(packetSpeed(1)).toBeCloseTo(theme.traffic.fast);
    expect(packetSpeed(270)).toBeLessThan(packetSpeed(3));
    expect(packetSpeed(20_000)).toBeLessThan(packetSpeed(270));
    expect(packetSpeed(1e12)).toBe(theme.traffic.minSpeed);
    expect(packetSpeed(null)).toBe(theme.traffic.minSpeed);
  });

  it("fills slots in an order that keeps packets spread out", () => {
    const order = slotOrder(16);
    expect([...order].sort((a, b) => a - b)).toEqual(
      Array.from({ length: 16 }, (_, i) => i),
    );
    // The first two are half a cable apart, the first four a quarter.
    expect(order.slice(0, 4)).toEqual([0, 8, 4, 12]);
    expect(slotOrder(5)).toHaveLength(5);
  });

  it("fades a packet in where it is as the count grows, without moving the others", () => {
    const at = (n: number) => packetsOnCable(0.3, n, 16);
    expect(at(0)).toEqual([]);
    expect(at(2.5)).toHaveLength(3);
    expect(at(2.5)[2]!.scale).toBeCloseTo(0.5);
    expect(at(3).slice(0, 2)).toEqual(at(2).slice(0, 2));
    for (const p of at(16)) {
      expect(p.along).toBeGreaterThanOrEqual(0);
      expect(p.along).toBeLessThan(1);
    }
  });

  it("travels along a cable's bends by arc length", () => {
    const path = pathOf([
      { x: 0, y: 0, z: 0 },
      { x: 3, y: 0, z: 0 },
      { x: 3, y: 0, z: 1 },
    ]);
    expect(path.length).toBeCloseTo(4);
    expect(pointAlong(path, 0.5)).toEqual({ x: 2, y: 0, z: 0 });
    expect(pointAlong(path, 0.875)).toEqual({ x: 3, y: 0, z: 0.5 });
    expect(pointAlong(path, 1)).toEqual({ x: 3, y: 0, z: 1 });
  });
});

describe("errors", () => {
  it("puffs more red the more a node fails, and none when nothing fails", () => {
    expect(puffCount(0)).toBe(0);
    expect(puffs(puffCount(0), 500)).toEqual([]);
    expect(puffCount(10)).toBeGreaterThan(puffCount(0.5));
    expect(puffCount(1e6)).toBe(theme.puffs.max);
  });

  it("rises and drifts out, growing in and shrinking away over its life", () => {
    const life = theme.puffs.lifeMs;
    const track = [0.05, 0.5, 0.95].map((f) => puffs(1, f * life)[0]!);
    expect(track[1]!.y).toBeGreaterThan(track[0]!.y);
    expect(track[2]!.y).toBeGreaterThan(track[1]!.y);
    expect(track[1]!.scale).toBeGreaterThan(track[0]!.scale);
    expect(track[1]!.scale).toBeGreaterThan(track[2]!.scale);
  });
});

describe("tooltip", () => {
  it("gives the real numbers, with — for no data", () => {
    const lines = nodeTooltip(
      metrics({
        queueDepth: 511.4,
        utilization: 1.38,
        p50Ms: null,
        p99Ms: null,
      }),
      { broker: false },
    );
    expect(lines).toContain("Waiting 511");
    expect(lines[0]).toMatch(/^Overloaded/);
    expect(lines.at(-1)).toBe("p50 — · p99 —");
  });

  it("names a broker's backlog and its oldest message", () => {
    const lines = nodeTooltip(
      metrics({ queueDepth: 1234, oldestMessageAgeMs: 42_000 }),
      { broker: true },
    );
    expect(lines).toContain("Backlog 1,234 messages, oldest 42 s");
  });
});
