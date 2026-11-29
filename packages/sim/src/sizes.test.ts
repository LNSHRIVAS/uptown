// Component sizes: a bigger instance of the same component, with its own
// servers and price from content. The behavior that matters: a bigger
// database serves more before it saturates, at a higher price.
import { componentDefaults, SIZE_IDS } from "@uptown/content";
import missingIndex from "@uptown/content/scenarios/missing-index.json";
import { describe, expect, it } from "vitest";
import { componentSpecFromContent, ContentError } from "./content";
import { createSim, run } from "./engine";
import { parseScenario, runScenario, ScenarioError } from "./scenario";
import type { NodeMetrics, Snapshot } from "./types";

const node = (s: Snapshot, id: string): NodeMetrics =>
  s.nodes.find((n) => n.nodeId === id)!;

describe("sizes in content", () => {
  it("cite a source for every size, and small is the component's defaults", () => {
    for (const component of Object.values(componentDefaults)) {
      if (component.sizes === undefined) continue;
      expect(Object.keys(component.sizes)).toEqual(SIZE_IDS);
      for (const size of Object.values(component.sizes)) {
        expect(size.source.trim().length).toBeGreaterThan(10);
      }
      const small = component.sizes.small;
      expect(small.concurrencyPerInstance).toBe(
        component.concurrencyPerInstance.value,
      );
      expect(small.costPerInstanceHour).toBe(
        component.costPerInstanceHour.value,
      );
      expect(small.queueCapacity ?? component.queueCapacity.value).toBe(
        component.queueCapacity.value,
      );
    }
  });

  it("grow in servers and price together", () => {
    for (const component of Object.values(componentDefaults)) {
      if (component.sizes === undefined) continue;
      const { small, medium, large } = component.sizes;
      expect(medium.concurrencyPerInstance).toBeGreaterThan(
        small.concurrencyPerInstance,
      );
      expect(large.concurrencyPerInstance).toBeGreaterThan(
        medium.concurrencyPerInstance,
      );
      expect(medium.costPerInstanceHour).toBeGreaterThan(
        small.costPerInstanceHour,
      );
      expect(large.costPerInstanceHour).toBeGreaterThan(
        medium.costPerInstanceHour,
      );
    }
  });

  it("are offered for the app server and the database only", () => {
    const sized = Object.values(componentDefaults)
      .filter((c) => c.sizes !== undefined)
      .map((c) => c.id);
    expect(sized.sort()).toEqual(["database", "server"]);
  });
});

describe("componentSpecFromContent with a size", () => {
  it("takes the size's servers, price and waiting room", () => {
    const db = componentSpecFromContent(componentDefaults.database, "large");
    expect(db.concurrencyPerInstance).toBe(8);
    expect(db.costPerInstanceHour).toBeCloseTo(0.712);
    expect(db.queueCapacity).toBe(92);
    expect(db.serviceTimeMs).toBe(
      componentSpecFromContent(componentDefaults.database).serviceTimeMs,
    );
  });

  it("refuses a size a one-size component does not come in", () => {
    expect(() =>
      componentSpecFromContent(componentDefaults.cache, "medium"),
    ).toThrow(ContentError);
    expect(componentSpecFromContent(componentDefaults.cache, "small")).toEqual(
      componentSpecFromContent(componentDefaults.cache),
    );
  });

  it("a medium app server has twice the small one's threads: half as busy, and it holds a load the small one cannot", () => {
    const at = (size: "small" | "medium", rate: number) => {
      const spec = componentSpecFromContent(componentDefaults.server, size);
      const sim = createSim(
        { nodes: [{ id: "app", spec, instances: 1 }], edges: [] },
        { seed: 1 },
      );
      const { snapshots } = run(sim, 1200, [
        { to: "app", rates: { read: rate } },
      ]);
      return snapshots.at(-1)!;
    };
    // 3 threads × 1000 / 200 ms = 15 req/s; 6 threads = 30 req/s.
    expect(node(at("small", 12), "app").utilization).toBeCloseTo(0.8, 2);
    expect(node(at("medium", 12), "app").utilization).toBeCloseTo(0.4, 2);
    expect(at("small", 25).totals.errorFraction).toBeGreaterThan(0.3);
    expect(at("medium", 25).totals.errorFraction).toBeLessThan(0.001);
  });
});

describe("a scenario node's size", () => {
  const lastSecond = (json: unknown): Snapshot => {
    let last: Snapshot | undefined;
    runScenario(parseScenario(json), (s) => (last = s));
    return last!;
  };
  const withDbSize = (size?: string) => ({
    ...missingIndex,
    events: [],
    nodes: missingIndex.nodes.map((n) =>
      n.id === "db" && size !== undefined ? { ...n, size } : n,
    ),
  });

  it("is read from the file, small when absent", () => {
    const scenario = parseScenario(withDbSize("medium"));
    expect(scenario.sizes["db"]).toBe("medium");
    expect(scenario.sizes["lb"]).toBe("small");
    expect(
      scenario.topology.nodes.find((n) => n.id === "db")!.spec
        .concurrencyPerInstance,
    ).toBe(4);
  });

  it("a large database carries the bakery's unindexed scans that melt the small one", () => {
    const small = lastSecond(withDbSize());
    const large = lastSecond(withDbSize("large"));
    expect(small.totals.errorFraction).toBeGreaterThan(0.2);
    expect(large.totals.errorFraction).toBeLessThan(0.01);
    expect(node(large, "db").utilization).toBeLessThan(0.5);
    // Four times the vCPUs at four times the price.
    expect(node(large, "db").costPerHour).toBeCloseTo(
      4 * node(small, "db").costPerHour,
      1,
    );
  });

  it("rejects an unknown size, and a size a one-size component lacks", () => {
    expect(() => parseScenario(withDbSize("huge"))).toThrow(
      /nodes\[2\]\.size "huge" is not a size/,
    );
    expect(() =>
      parseScenario({
        ...missingIndex,
        nodes: missingIndex.nodes.map((n) =>
          n.id === "lb" ? { ...n, size: "large" } : n,
        ),
      }),
    ).toThrow(ScenarioError);
  });
});
