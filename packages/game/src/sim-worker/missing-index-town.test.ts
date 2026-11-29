// The town view's check on missing-index.json, the opening scenario, with
// its scripted index event off: as the lunchtime rush builds, a crowd
// gathers outside the bakery with loading bubbles, some citizens turn back
// under storm clouds and the data center's roof light pulses; the player
// presses Add index on the database and the crowd melts away. Run through
// the worker's controller with the town's own pure mappings, as the page
// does. (Here beside the worker because only the worker may run the engine.)
import { describe, expect, it } from "vitest";
import { dataCenterLook, serviceLook } from "../scene/town/townVisuals";
import { townTheme } from "../scene/town/townTheme";
import { createController } from "./controller";
import { bundledScenarios } from "./scenarios";

function play() {
  const controller = createController({
    scenarios: bundledScenarios,
    now: () => 0,
    schedule: () => () => {},
  });
  controller.loadScenario("missing-index", { scriptedEvents: false });
  const stepTo = (t: number) => {
    while (controller.frame().timeSeconds < t) controller.step();
    return controller.frame();
  };
  const bakery = (t: number) => {
    const f = stepTo(t);
    const entries = f.scenario.map.entries;
    return {
      look: serviceLook(f.snapshot, entries[0]!, entries.length === 1),
      dc: dataCenterLook(f.snapshot, 0),
    };
  };
  return { controller, bakery };
}

describe("missing-index in the town", () => {
  it("is calm at the start: nobody waits outside, everyone leaves happy", () => {
    const { bakery } = play();
    const { look, dc } = bakery(10);
    expect(look.crowd).toBe(0);
    expect(look.loading).toBe(0);
    expect(look.stats.errorShare).toBe(0);
    expect(look.icon).toBe("heart");
    expect(look.walkersPerSecond).toBeGreaterThan(0.8);
    expect(dc.overloaded).toBe(false);
  });

  it("at 100 s: a full crowd with loading bubbles, citizens turned away, a red roof light", () => {
    const { bakery } = play();
    const { look, dc } = bakery(100);
    // Little's law: ~35 req/s × ~15 s in the system, hundreds waiting.
    expect(look.waiting).toBeGreaterThan(300);
    expect(look.crowd).toBe(townTheme.crowd.max.high);
    expect(look.loading).toBe(townTheme.loading.maxShare);
    expect(look.stats.errorShare).toBeGreaterThan(0.2);
    expect(look.icon).toBe("check");
    expect(dc.overloaded).toBe(true);
    // More people in the street than at the quiet start.
    expect(look.walkersPerSecond).toBeGreaterThan(
      play().bakery(10).look.walkersPerSecond,
    );
  });

  it("after Add index the crowd melts away and the roof light goes out", () => {
    const { controller, bakery } = play();
    const before = bakery(100).look.crowd;
    controller.act({ kind: "setIndexed", node: "db", indexed: true });
    const crowd = [110, 115, 120, 125].map((t) => bakery(t).look.crowd);
    for (let k = 1; k < crowd.length; k++)
      expect(crowd[k]!).toBeLessThan(crowd[k - 1]!);
    expect(crowd[0]!).toBeLessThan(before);
    const after = bakery(140);
    // ~35 req/s × ~0.2 s ≈ 7 waiting: one or two outside the door at most.
    expect(after.look.waiting).toBeLessThan(10);
    expect(after.look.crowd).toBeLessThan(4);
    expect(after.look.loading).toBe(0);
    expect(after.look.stats.errorShare).toBe(0);
    expect(after.look.icon).toBe("heart");
    expect(after.dc.overloaded).toBe(false);
  });
});
