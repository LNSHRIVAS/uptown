// Every shipped scenario lays out cleanly in the data center view: no two
// cables cross, no cable doubles back, and each column lines up across the
// flow, evenly spaced. A new scenario file is checked by being added.
// (Here beside the worker because only the worker may load scenarios.)
import { parseScenario } from "@uptown/sim";
import { describe, expect, it } from "vitest";
import { countCrossings, layoutScene } from "../scene/layout";
import { dataCenterMap } from "./actions";
import { bundledScenarios } from "./scenarios";

const files = Object.keys(bundledScenarios).sort();

describe.each(files)("%s", (file) => {
  const map = dataCenterMap(parseScenario(bundledScenarios[file]));
  const layout = layoutScene(map);

  it("has no cable crossings", () => {
    expect(countCrossings(layout.cables)).toBe(0);
  });

  it("has no cable that doubles back against the flow", () => {
    for (const cable of layout.cables) {
      const us = cable.plan.map((p) => p.u);
      for (let i = 1; i < us.length; i++) {
        expect(us[i]!, `${cable.from} → ${cable.to}`).toBeGreaterThanOrEqual(
          us[i - 1]! - 1e-9,
        );
      }
    }
  });

  it("lines each column up across the flow, evenly spaced, nodes apart", () => {
    const columns = new Map<string, number[]>();
    for (const n of layout.nodes) {
      const key = n.u.toFixed(6);
      columns.set(key, [...(columns.get(key) ?? []), n.v]);
    }
    for (const vs of columns.values()) {
      vs.sort((a, b) => a - b);
      const gaps = vs.slice(1).map((v, i) => v - vs[i]!);
      for (const g of gaps) {
        expect(g).toBeGreaterThan(0);
        expect(g).toBeCloseTo(gaps[0]!);
      }
    }
  });
});

it("checks every shipped scenario", () => {
  expect(files.length).toBeGreaterThanOrEqual(14);
});
