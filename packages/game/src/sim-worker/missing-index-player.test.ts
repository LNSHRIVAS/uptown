// The engineer panel's check on missing-index.json with its scripted index
// event turned off: the site melts, the player opens the database's panel
// (it says why), presses Add index, and the site recovers. Run through the
// worker's controller with the panel's own pure functions, as the page
// does. (Here beside the worker because only the worker may run the engine.)
import { describe, expect, it } from "vitest";
import { metricRows, nodeInsight } from "../ui/engineer";
import type { WorkerFrame } from "../worker-api";
import { createController } from "./controller";
import { bundledScenarios } from "./scenarios";

function playFor(seconds: number) {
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
  stepTo(seconds);
  return { controller, stepTo };
}

const node = (f: WorkerFrame, id: string) => ({
  state: f.nodes.find((n) => n.id === id)!,
  metrics: f.snapshot!.nodes.find((n) => n.nodeId === id)!,
});
const view = (f: WorkerFrame) => ({
  snapshot: f.snapshot,
  nodes: f.nodes,
  map: f.scenario.map,
});
const insight = (f: WorkerFrame, id: string) => {
  const n = node(f, id);
  return nodeInsight(n.state, n.metrics, view(f));
};
const success = (f: WorkerFrame) => 1 - f.snapshot!.totals.errorFraction;

describe("missing-index, fixed by the player", () => {
  it("without the event, nothing fixes itself", () => {
    const { stepTo } = playFor(100);
    expect(success(stepTo(100))).toBeLessThan(0.8);
    const later = stepTo(200);
    expect(success(later)).toBeLessThan(0.8);
    expect(node(later, "db").state.indexed).toBe(false);
  });

  it("the panels say where the time goes", () => {
    const { controller } = playFor(100);
    const f = controller.frame();
    // The app's threads are held on the database, and it turns requests away.
    const app = insight(f, "app");
    expect(app.tone).toBe("bad");
    expect(app.text).toMatch(
      /^Threads are waiting on the database: calls to db take/,
    );
    expect(app.text).toMatch(/fail here/);
    // The database is busy with unindexed scans, and offers the index.
    const db = insight(f, "db");
    expect(db.text).toMatch(/scan whole tables: an index/);
    expect(node(f, "db").state.canIndex).toBe(true);
    // The balancer is fine itself, but its calls fail at the app servers.
    const lb = insight(f, "lb");
    expect(lb.tone).toBe("bad");
    expect(lb.text).toMatch(/fail further down, at the app servers/);
    const queue = metricRows(node(f, "app").state, node(f, "app").metrics).find(
      (r) => r.tech === "queue depth",
    )!;
    expect(queue.label).toBe("Waiting in line");
    expect(queue.tone).toBe("warn");
  });

  it("pressing Add index on the database recovers the site", () => {
    const { controller, stepTo } = playFor(100);
    // The sparklines' last minute: the app busy past 100%, failing.
    const before = controller.frame().history.at(-1)!.nodes["app"]!;
    expect(before.utilization).toBeGreaterThan(1);
    expect(before.errorRate).toBeGreaterThan(1);
    controller.act({ kind: "setIndexed", node: "db", indexed: true });
    expect(controller.getActionLog()).toEqual([
      {
        atTick: 1000,
        action: { kind: "setIndexed", node: "db", indexed: true },
      },
    ]);
    // The backlog drains within ~20 s (the scripted run's figure), then all
    // 35 req/s are served with nothing failing.
    const f = stepTo(160);
    expect(success(f)).toBeGreaterThan(0.999);
    expect(f.snapshot!.totals.throughput).toBeCloseTo(35, 0);
    expect(f.snapshot!.totals.p99Ms).toBeLessThan(1_000);
    expect(insight(f, "db").tone).toBe("ok");
    expect(insight(f, "app").tone).toBe("ok");
    // ... and calm at the end of the next one.
    const after = f.history.at(-1)!.nodes["app"]!;
    expect(after.utilization).toBeLessThan(0.85);
    expect(after.errorRate).toBeLessThan(0.005);
  });
});
