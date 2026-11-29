// The data center view's check on missing-index.json: at 100 s the
// database glows red-hot and the app's line of waiting figures is long
// (the app is past 100%, overloaded); after the index event at 120 s both
// calm down. The look comes from the real simulation's snapshots through
// the same mappings the scene draws with. (Here beside the worker because
// only the worker may run the engine.)
import { parseScenario, runScenario, type Snapshot } from "@uptown/sim";
import { describe, expect, it } from "vitest";
import { theme } from "../scene/theme";
import {
  crowdCount,
  heatColor,
  nodeLook,
  puffCount,
  utilizationText,
} from "../scene/visuals";
import { bundledScenarios } from "./scenarios";

const seconds: Snapshot[] = [];
runScenario(parseScenario(bundledScenarios["missing-index"]), (s) =>
  seconds.push(s),
);
const at = (t: number, id: string) =>
  seconds[t - 1]!.nodes.find((n) => n.nodeId === id)!;
const red = heatColor(1);
const redness = (c: { r: number; g: number; b: number }) =>
  c.r - Math.max(c.g, c.b);

describe("missing-index in the data center view", () => {
  it("at 100 s: the database glows red and the app's crowd is long", () => {
    const db = nodeLook(at(100, "db"), 0);
    expect(redness(db.glowColor)).toBeGreaterThan(0.8 * redness(red));
    expect(db.windowIntensity).toBeGreaterThan(0.8 * theme.heat.windowFull);
    // The app servers are past 100%: "overloaded", never "138%".
    expect(nodeLook(at(100, "app"), 0).overloaded).toBe(true);
    expect(utilizationText(at(100, "app").utilization)).toBe("overloaded");
    expect(crowdCount(at(100, "app").queueDepth)).toBe(theme.crowd.max);
    // Over a quarter of the requests are turned away there: red puffs.
    expect(puffCount(at(100, "app").errorRate)).toBeGreaterThan(3);
  });

  it("after the index: both calm down", () => {
    const db = nodeLook(at(170, "db"), 0);
    const app = nodeLook(at(170, "app"), 0);
    expect(redness(db.glowColor)).toBeLessThan(0);
    expect(db.windowIntensity).toBeLessThan(0.15);
    expect(app.overloaded).toBe(false);
    expect(redness(app.glowColor)).toBeLessThan(0.5 * redness(red));
    expect(crowdCount(at(170, "app").queueDepth)).toBe(0);
    expect(puffCount(at(170, "app").errorRate)).toBe(0);
  });

  it("drains the app's crowd within ~20 s of the index", () => {
    const counts = [121, 130, 140, 145].map((t) =>
      crowdCount(at(t, "app").queueDepth),
    );
    for (let i = 1; i < counts.length; i++)
      expect(counts[i]!).toBeLessThan(counts[i - 1]!);
    expect(counts.at(-1)).toBeLessThan(1);
  });
});
