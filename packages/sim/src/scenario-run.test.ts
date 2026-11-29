// Stepping a scenario one tick at a time (startScenario / advanceScenario),
// as the game's worker does: the same snapshots as the headless runner,
// events applied on time, and "keep running" past the end with the clients
// held at their last rate.

import cascadeCacheDown from "@uptown/content/scenarios/database-cascade-cache-down.json";
import ok from "@uptown/content/scenarios/single-server-ok.json";
import { describe, expect, it } from "vitest";
import {
  advanceScenario,
  parseScenario,
  runScenario,
  scenarioFinished,
  scenarioTimeSeconds,
  startScenario,
  type ScenarioRun,
} from "./scenario";
import type { Snapshot } from "./types";

function advance(run: ScenarioRun, ticks: number) {
  const snapshots: Snapshot[] = [];
  for (let i = 0; i < ticks; i++) {
    const next = advanceScenario(run);
    run = next.run;
    snapshots.push(next.snapshot);
  }
  return { run, snapshots };
}

describe("advanceScenario", () => {
  it("gives exactly the snapshots runScenario reports, events included", () => {
    const scenario = parseScenario(cascadeCacheDown);
    const seconds: Snapshot[] = [];
    runScenario(scenario, (s) => seconds.push(s));
    const ticks = scenario.durationSeconds * 10;
    const { snapshots } = advance(startScenario(scenario), ticks);
    expect(snapshots.filter((s) => s.tick % 10 === 0)).toEqual(seconds);
  });

  it("applies an event at the first tick starting at its time", () => {
    const scenario = parseScenario(cascadeCacheDown); // cache down at 130 s
    const { run } = advance(startScenario(scenario), 1_300);
    expect(scenarioTimeSeconds(run)).toBe(130);
    const cache = () =>
      run.sim.topology.nodes.find((n) => n.id === "cache")!.down;
    expect(cache()).toBeFalsy();
    const next = advanceScenario(run);
    expect(next.snapshot.nodes.find((n) => n.nodeId === "cache")!.down).toBe(
      true,
    );
  });

  it("does not modify the run it is given", () => {
    const run = startScenario(parseScenario(ok));
    advanceScenario(run);
    expect(run.sim.tick).toBe(0);
    expect(run.nextEvent).toBe(0);
  });

  it("finishes at durationSeconds, then keeps running with the clients at their rate then", () => {
    // 10 req/s until the 30 s end, then a ramp the run never plays.
    const scenario = parseScenario({
      ...ok,
      clients: [
        {
          ...ok.clients[0]!,
          rate: {
            kind: "piecewise",
            points: [
              { atSeconds: 0, rps: 10 },
              { atSeconds: 30, rps: 10 },
              { atSeconds: 60, rps: 100 },
            ],
          },
        },
      ],
    });
    const played = advance(startScenario(scenario), 299);
    expect(scenarioFinished(played.run)).toBe(false);
    const end = advance(played.run, 1);
    expect(scenarioFinished(end.run)).toBe(true);
    const beyond = advance(end.run, 300).snapshots;
    for (const s of beyond) expect(s.totals.offeredRate).toBeCloseTo(10, 9);
  });
});
