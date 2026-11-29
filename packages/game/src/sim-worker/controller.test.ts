// The worker's run loop on a fake clock: speed, pause, step, the finished
// state, catch-up, the action log and replays.
import cascadeCacheDown from "@uptown/content/scenarios/database-cascade-cache-down.json";
import ok from "@uptown/content/scenarios/single-server-ok.json";
import { parseScenario } from "@uptown/sim";
import { describe, expect, it } from "vitest";
import type { WorkerFrame } from "../worker-api";
import { replay } from "./actions";
import {
  createController,
  MAX_CATCH_UP_SECONDS,
  WAKE_INTERVAL_MS,
  type Controller,
} from "./controller";

/** A controller on a fake wall clock that tests move by hand. */
function harness() {
  let now = 0;
  let pending: { at: number; wake: () => void } | null = null;
  const frames: WorkerFrame[] = [];
  const controller: Controller = createController({
    scenarios: { ok, "cache-down": cascadeCacheDown },
    now: () => now,
    schedule: (wake, ms) => {
      const entry = { at: now + ms, wake };
      pending = entry;
      return () => {
        if (pending === entry) pending = null;
      };
    },
  });
  controller.subscribe((f) => frames.push(f));
  /** Moves the clock on, firing each wake that falls due. */
  const advance = (ms: number) => {
    const end = now + ms;
    while (pending !== null && pending.at <= end) {
      const due: { at: number; wake: () => void } = pending;
      pending = null;
      now = due.at;
      due.wake();
    }
    now = end;
  };
  /** Moves the clock on without firing, then fires the one pending wake. */
  const stall = (ms: number) => {
    now += ms;
    const due = pending;
    pending = null;
    due?.wake();
  };
  return {
    controller,
    frames,
    advance,
    stall,
    isScheduled: () => pending !== null,
  };
}

describe("the worker's run loop", () => {
  it("runs 10 ticks per simulated second × speed, per wall second", () => {
    for (const speed of [1, 2, 5, 10] as const) {
      const { controller, advance } = harness();
      controller.loadScenario("cache-down");
      controller.setSpeed(speed);
      controller.play();
      advance(3_000);
      // Within a wake of the exact count.
      const expected = 3 * 10 * speed;
      expect(controller.frame().tick).toBeGreaterThanOrEqual(
        expected - Math.ceil((WAKE_INTERVAL_MS / 1000) * 10 * speed),
      );
      expect(controller.frame().tick).toBeLessThanOrEqual(expected);
    }
  });

  it("every frame carries its tick and simulated time, matching its snapshot", () => {
    const { controller, frames, advance } = harness();
    controller.loadScenario("cache-down");
    controller.setSpeed(10);
    controller.play();
    advance(1_000);
    const ticking = frames.filter((f) => f.snapshot !== null);
    expect(ticking.length).toBeGreaterThan(30);
    for (const f of ticking) {
      expect(f.snapshot!.tick).toBe(f.tick);
      expect(f.snapshot!.timeSeconds).toBeCloseTo(f.timeSeconds, 12);
      expect(f.timing.ticks).toBeGreaterThan(0);
    }
    // Strictly increasing, so the renderer can interpolate between two.
    for (let i = 1; i < ticking.length; i++) {
      expect(ticking[i]!.tick).toBeGreaterThan(ticking[i - 1]!.tick);
    }
  });

  it("pause stops the ticks and the timer; play picks up from the same tick", () => {
    const { controller, advance, isScheduled } = harness();
    controller.loadScenario("ok");
    controller.play();
    advance(1_000);
    controller.pause();
    const paused = controller.frame().tick;
    expect(isScheduled()).toBe(false);
    advance(5_000);
    expect(controller.frame().tick).toBe(paused);
    controller.play();
    advance(1_000);
    expect(controller.frame().tick).toBeGreaterThan(paused);
  });

  it("step runs exactly one tick and leaves the run paused", () => {
    const { controller, frames } = harness();
    controller.loadScenario("ok");
    controller.step();
    controller.step();
    expect(controller.frame().tick).toBe(2);
    expect(controller.frame().playing).toBe(false);
    expect(frames.at(-1)!.snapshot!.tick).toBe(2);
  });

  it("stops at durationSeconds as finished; restart or keep running", () => {
    const { controller, advance } = harness();
    controller.loadScenario("ok"); // 30 s
    controller.setSpeed(10);
    controller.play();
    advance(10_000);
    const end = controller.frame();
    expect(end.tick).toBe(300);
    expect(end.finished).toBe(true);
    expect(end.playing).toBe(false);
    controller.play(); // no effect once finished
    controller.step();
    expect(controller.frame().tick).toBe(300);

    controller.keepRunning();
    advance(1_000);
    expect(controller.frame().tick).toBeGreaterThan(300);
    expect(controller.frame().finished).toBe(false);
    expect(controller.frame().snapshot!.totals.offeredRate).toBeCloseTo(9, 9);

    controller.restart();
    expect(controller.frame().tick).toBe(0);
    expect(controller.frame().keepRunning).toBe(false);
    expect(controller.frame().snapshot).toBeNull();
  });

  it("with scripted events off, keeps running past durationSeconds", () => {
    const { controller, advance } = harness();
    controller.loadScenario("ok", { scriptedEvents: false }); // 30 s
    expect(controller.frame().keepRunning).toBe(true);
    controller.setSpeed(10);
    controller.play();
    advance(5_000); // 50 simulated seconds
    const f = controller.frame();
    expect(f.tick).toBeGreaterThan(300);
    expect(f.finished).toBe(false);
    expect(f.playing).toBe(true);
    // The clients hold the rate they had at the end.
    expect(f.snapshot!.totals.offeredRate).toBeCloseTo(9, 9);
    controller.restart();
    expect(controller.frame().keepRunning).toBe(true);
  });

  it("falls behind instead of spiralling when a wake comes late", () => {
    const { controller, advance, stall } = harness();
    controller.loadScenario("cache-down");
    controller.setSpeed(10);
    controller.play();
    advance(1_000);
    const before = controller.frame().tick;
    // The next wake fires 5 s late (a stalled tab): it runs at most
    // MAX_CATCH_UP_SECONDS of wall time's ticks, not 5 s of them.
    stall(5_000);
    const ran = controller.frame().tick - before;
    expect(ran).toBe(MAX_CATCH_UP_SECONDS * 10 * 10);
    // Then it carries on at the normal pace.
    advance(1_000);
    expect(controller.frame().tick - before - ran).toBeGreaterThan(90);
  });
});

describe("player actions", () => {
  it("apply between ticks, are logged with their tick, and change the next snapshot", () => {
    const { controller } = harness();
    controller.loadScenario("cache-down");
    for (let i = 0; i < 50; i++) controller.step();
    controller.act({ kind: "setDown", node: "db", down: true });
    expect(controller.getActionLog()).toEqual([
      { atTick: 50, action: { kind: "setDown", node: "db", down: true } },
    ]);
    expect(controller.frame().nodes.find((n) => n.id === "db")!.down).toBe(
      true,
    );
    controller.step();
    const db = controller
      .frame()
      .snapshot!.nodes.find((n) => n.nodeId === "db")!;
    expect(db.down).toBe(true);
  });

  it("instances, rack-timeout and indexes show in the node state", () => {
    const { controller } = harness();
    controller.loadScenario("cache-down");
    controller.act({ kind: "setInstances", node: "app1", instances: 4 });
    controller.act({ kind: "setDropStale", node: "app1", dropStale: true });
    const app1 = controller.frame().nodes.find((n) => n.id === "app1")!;
    expect(app1).toMatchObject({
      instances: 4,
      dropStale: true,
      canDropStale: true,
    });
    const db = controller.frame().nodes.find((n) => n.id === "db")!;
    expect(db.canDropStale).toBe(false);
    expect(app1.offline).toBe(false);
    controller.act({ kind: "setInstances", node: "app2", instances: 0 });
    const app2 = controller.frame().nodes.find((n) => n.id === "app2")!;
    expect(app2).toMatchObject({ down: false, offline: true });
    expect(() =>
      controller.act({ kind: "setInstances", node: "app1", instances: -1 }),
    ).toThrow();
    expect(controller.getActionLog()).toHaveLength(3);
  });

  it("a cache's hit rate shows in its node state, with its sourced range, and can be set", () => {
    const { controller } = harness();
    controller.loadScenario("cache-down");
    const cache = () => controller.frame().nodes.find((n) => n.id === "cache")!;
    // components/cache.json: 93% by default, 81%–99% in its source.
    expect(cache()).toMatchObject({
      hitRate: 0.93,
      hitRateRange: { min: 0.81, max: 0.99 },
      cachedTypes: ["read"],
      failOpen: true,
      aside: true,
    });
    expect(controller.frame().nodes.find((n) => n.id === "db")!.hitRate).toBe(
      null,
    );
    controller.act({ kind: "setHitRate", node: "cache", hitRate: 0.5 });
    expect(cache().hitRate).toBe(0.5);
    expect(() =>
      controller.act({ kind: "setHitRate", node: "cache", hitRate: 2 }),
    ).toThrow();
  });

  it("replaying the log gives exactly the snapshots of the live session", () => {
    const { controller, frames, advance } = harness();
    controller.loadScenario("cache-down");
    controller.setSpeed(10);
    controller.play();
    advance(2_000);
    controller.act({ kind: "setInstances", node: "app2", instances: 1 });
    advance(3_000);
    controller.act({ kind: "setDown", node: "cache", down: true });
    controller.act({ kind: "setDropStale", node: "app3", dropStale: true });
    controller.act({ kind: "setHitRate", node: "cache", hitRate: 0.6 });
    advance(4_000);
    controller.pause();
    const live = new Map(
      frames.filter((f) => f.snapshot).map((f) => [f.tick, f.snapshot!]),
    );
    const ticks = controller.frame().tick;
    const replayed = replay(
      parseScenario(cascadeCacheDown),
      controller.getActionLog(),
      ticks,
    );
    expect(replayed).toHaveLength(ticks);
    for (const [tick, snapshot] of live) {
      expect(replayed[tick - 1]).toEqual(snapshot);
    }
  });
});

describe("history and scripted events", () => {
  it("frames carry one sample per simulated second, the last 60", () => {
    const { controller } = harness();
    controller.loadScenario("cache-down");
    for (let i = 0; i < 25; i++) controller.step();
    expect(controller.frame().history.map((h) => h.timeSeconds)).toEqual([
      1, 2,
    ]);
    for (let i = 0; i < 700; i++) controller.step();
    const history = controller.frame().history;
    expect(history).toHaveLength(60);
    expect(history.at(-1)!.timeSeconds).toBe(72);
    expect(Object.keys(history[0]!.nodes)).toContain("db");
    controller.restart();
    expect(controller.frame().history).toEqual([]);
  });

  it("without scripted events, the scenario's outage never happens, across restarts", () => {
    const { controller } = harness();
    // database-cascade-cache-down.json takes the cache down by an event.
    const cacheDown = () =>
      controller.frame().snapshot!.nodes.find((n) => n.nodeId === "cache")!
        .down;
    const ticks =
      10 *
      controller.listScenarios().find((s) => s.id === "cache-down")!
        .durationSeconds;
    expect(
      controller.listScenarios().find((s) => s.id === "cache-down")!.eventCount,
    ).toBeGreaterThan(0);
    const anyDown = () => {
      let seen = false;
      for (let i = 0; i < ticks; i++) {
        controller.step();
        seen ||= cacheDown();
      }
      return seen;
    };
    controller.loadScenario("cache-down");
    expect(controller.frame().scriptedEvents).toBe(true);
    expect(anyDown()).toBe(true);
    controller.loadScenario("cache-down", { scriptedEvents: false });
    expect(controller.frame().scriptedEvents).toBe(false);
    expect(anyDown()).toBe(false);
    controller.restart();
    expect(controller.frame().scriptedEvents).toBe(false);
    expect(anyDown()).toBe(false);
  });
});

describe("scenarios", () => {
  it("lists every scenario it was given, with what the picker shows", () => {
    const { controller } = harness();
    const list = controller.listScenarios();
    expect(list.map((s) => s.id).sort()).toEqual(["cache-down", "ok"]);
    expect(list.find((s) => s.id === "ok")).toMatchObject({
      durationSeconds: 30,
      nodeCount: 1,
    });
  });

  it("gives each scenario's wiring for the data center view", () => {
    const { controller } = harness();
    const { map } = controller
      .listScenarios()
      .find((s) => s.id === "cache-down")!;
    expect(map.nodes.map((n) => n.kind)).toEqual([
      "load-balancer",
      "server",
      "server",
      "server",
      "cache",
      "database",
    ]);
    expect(map.entries).toEqual(["lb"]);
    expect(map.edges).toContainEqual({
      from: "lb",
      to: "app1",
      mode: "sync",
      filter: null,
    });
    expect(map.nodes.every((n) => n.position === null)).toBe(true);
  });

  it("rejects unknown scenarios and speeds", () => {
    const { controller } = harness();
    expect(() => controller.loadScenario("nope")).toThrow(/Unknown scenario/);
    expect(() => controller.setSpeed(3 as never)).toThrow(/Speed/);
    expect(() => controller.play()).toThrow(/No scenario/);
  });
});

describe("designs in the run loop", () => {
  it("runs each loaded design afresh and playing, with a new revision", () => {
    const { controller, advance } = harness();
    const empty = controller.newDesign("bakery-orders");
    const report = controller.loadDesign(empty);
    expect(report.runs).toBe(false);
    expect(controller.frame().scenario).toMatchObject({
      id: "design",
      revision: 1,
    });
    const built = {
      ...empty,
      pieces: [
        {
          id: "app",
          kind: "server",
          size: "medium" as const,
          instances: 3,
          tile: { u: 2, v: 0 },
        },
      ],
      clients: empty.clients.map((c) => ({ ...c, to: "app" })),
    };
    expect(controller.loadDesign(built).runs).toBe(true);
    advance(2_000);
    const f = controller.frame();
    expect(f.scenario.revision).toBe(2);
    expect(f.playing).toBe(true);
    expect(f.tick).toBeGreaterThan(10);
    expect(f.snapshot!.totals.offeredRate).toBeCloseTo(35, 0);
    // Restart runs the same design again from tick 0.
    controller.restart();
    expect(controller.frame().tick).toBe(0);
    expect(controller.frame().scenario.revision).toBe(2);
  });
});
