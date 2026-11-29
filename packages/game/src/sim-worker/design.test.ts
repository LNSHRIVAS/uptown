// Build mode in the worker: the drawer's catalog, designs to and from
// scenarios, and the friendly report. The design runs in the real engine.
import missingIndex from "@uptown/content/scenarios/missing-index.json";
import uploadsQueue from "@uptown/content/scenarios/uploads-queue.json";
import {
  advanceScenario,
  parseScenario,
  startScenario,
  type Snapshot,
} from "@uptown/sim";
import { describe, expect, it } from "vitest";
import type { Design, DesignPiece } from "../worker-api";
import {
  catalog,
  designReport,
  designToScenario,
  designChange,
  findLoop,
  newDesign,
  scenarioToDesign,
} from "./design";

const piece = (
  id: string,
  kind: string,
  u: number,
  v = 0,
  more: Partial<DesignPiece> = {},
): DesignPiece => ({
  id,
  kind,
  size: "small",
  instances: 1,
  tile: { u, v },
  ...more,
});

/** The bakery from an empty room: door → lb → app (×3) → db. */
function bakery(extra: Partial<Design> = {}): Design {
  const empty = newDesign("bakery-orders");
  return {
    ...empty,
    pieces: [
      piece("lb", "load-balancer", 2),
      piece("app", "server", 6, 0, { instances: 3 }),
      piece("db", "database", 10),
    ],
    cables: [
      { from: "lb", to: "app", mode: "sync" },
      { from: "app", to: "db", mode: "sync" },
    ],
    clients: empty.clients.map((c) => ({ ...c, to: "lb" })),
    ...extra,
  };
}

function runFor(design: Design, seconds: number): Snapshot {
  let run = startScenario(designReport(design).scenario);
  let last: Snapshot | undefined;
  for (let i = 0; i < seconds * 10; i++) {
    const next = advanceScenario(run);
    run = next.run;
    last = next.snapshot;
  }
  return last!;
}

describe("catalog", () => {
  it("offers the six cards with their prices, sizes only where the engine has them", () => {
    const c = catalog("bakery-orders");
    expect(c.cards.map((x) => x.component)).toEqual([
      "server",
      "database",
      "cache",
      "cdn",
      "load-balancer",
      "queue",
    ]);
    const server = c.cards.find((x) => x.component === "server")!;
    expect(server.monthly).toBeCloseTo(0.034 * 730, 1);
    expect(server.sizes?.map((s) => s.product)).toEqual([
      "Standard-1X",
      "Standard-2X",
      "Performance-L",
    ]);
    expect(server.sizes?.[1]?.monthly).toBeGreaterThan(server.monthly);
    expect(c.cards.find((x) => x.component === "cache")!.sizes).toBeNull();
    expect(
      c.cards.find((x) => x.component === "queue")!.perMillionRequests,
    ).toBeCloseTo(1.2);
  });

  it("shows the bakery's transactions ✓ on the database and ✗ on the cache, from the engine's check", () => {
    const c = catalog("bakery-orders");
    expect(c.service?.needs).toEqual(["Transactions"]);
    const db = c.cards.find((x) => x.component === "database")!;
    const cache = c.cards.find((x) => x.component === "cache")!;
    expect(db.requirements).toEqual([
      { label: "Transactions", met: true, reason: null },
    ]);
    expect(cache.requirements[0]).toMatchObject({
      label: "Transactions",
      met: false,
    });
    expect(cache.requirements[0]!.reason).toMatch(
      /Cache does not support transactions/,
    );
    // Instead of a bare ✗, the cache says why in the service's words.
    expect(cache.aloneHint).toBe("Can't store the orders on its own");
    expect(db.aloneHint).toBeNull();
    // A card that stores nothing shows no requirement.
    expect(c.cards.find((x) => x.component === "server")!.requirements).toEqual(
      [],
    );
    // The noticeboard needs nothing: no hints at all.
    expect(
      catalog("noticeboard").cards.every((x) => x.requirements.length === 0),
    ).toBe(true);
  });

  it("offers only the cards a level unlocks", () => {
    expect(
      catalog("bakery-orders", "starter").cards.map((c) => c.component),
    ).toEqual(["server", "database", "cache"]);
    expect(() => catalog(null, "nope")).toThrow(/Unknown level/);
  });
});

describe("designReport", () => {
  it("an empty room cannot run yet, and says what to do", () => {
    const { report, scenario } = designReport(newDesign("bakery-orders"));
    expect(report.runs).toBe(false);
    expect(report.problems[0]!.message).toMatch(/room is empty/);
    expect(scenario.topology.nodes).toEqual([]);
  });

  it("asks for the door to be connected, and runs the pieces idle meanwhile", () => {
    const d = bakery();
    const { report, scenario } = designReport({
      ...d,
      clients: d.clients.map((c) => ({ ...c, to: null })),
    });
    expect(report.runs).toBe(false);
    expect(report.problems[0]!.message).toMatch(
      /Nothing is connected to the bakery's door yet/,
    );
    expect(scenario.topology.nodes).toHaveLength(3);
    expect(scenario.clients).toEqual([]);
  });

  it("names a loop and drops its cables from the idle run", () => {
    const d = bakery({
      cables: [
        { from: "lb", to: "app", mode: "sync" },
        { from: "app", to: "db", mode: "sync" },
        { from: "db", to: "app", mode: "sync" },
      ],
    });
    expect(findLoop(d)).toEqual(["app", "db", "app"]);
    const { report, scenario } = designReport(d);
    expect(report.runs).toBe(false);
    expect(report.problems[0]).toMatchObject({
      level: "error",
      pieces: ["app", "db"],
    });
    expect(report.problems[0]!.message).toMatch(/app → db → app/);
    expect(scenario.topology.edges).toEqual([]);
  });

  it("a working bakery runs with nothing to warn about, and holds the lunchtime rush", () => {
    const { report } = designReport(bakery());
    expect(report).toEqual({ runs: true, problems: [], ordersSafe: true });
    const s = runFor(bakery(), 60);
    expect(s.totals.errorFraction).toBeLessThan(0.001);
    expect(s.totals.throughput).toBeCloseTo(35, 0);
  });

  it("allows a wrong choice and lets the simulation show it: one app server melts", () => {
    const one = bakery({
      pieces: [
        piece("lb", "load-balancer", 2),
        piece("app", "server", 6),
        piece("db", "database", 10),
      ],
    });
    expect(designReport(one).report.runs).toBe(true);
    // 35 req/s at one server's 15: requests fail, by the model, not a rule.
    expect(runFor(one, 90).totals.errorFraction).toBeGreaterThan(0.3);
  });

  it("warns, from the engine's requirement check, when orders end at a cache", () => {
    const d = bakery({
      pieces: [
        piece("lb", "load-balancer", 2),
        piece("app", "server", 6, 0, { instances: 3 }),
        piece("cache", "cache", 10),
      ],
      cables: [
        { from: "lb", to: "app", mode: "sync" },
        { from: "app", to: "cache", mode: "sync" },
      ],
    });
    const { report } = designReport(d);
    expect(report.runs).toBe(true);
    expect(report.ordersSafe).toBe(false);
    expect(report.problems).toEqual([
      {
        level: "warning",
        message:
          'Bakery orders needs transactions, but its writes end at "cache" (Cache (Redis)), which does not support transactions.',
        pieces: ["cache"],
      },
    ]);
  });

  it("warns about a piece no traffic reaches", () => {
    const d = bakery({
      pieces: [...bakery().pieces, piece("spare", "server", 6, 4)],
    });
    const { report } = designReport(d);
    expect(report.runs).toBe(true);
    expect(report.problems).toEqual([
      {
        level: "warning",
        message:
          "The app server \"spare\" isn't connected to the bakery's door, so no traffic reaches it.",
        pieces: ["spare"],
      },
    ]);
  });
});

describe("designs and scenario files", () => {
  it("save as a scenario the engine reads, with sizes and positions", () => {
    const d = bakery({
      pieces: [
        piece("lb", "load-balancer", 2),
        piece("app", "server", 6, -3, { size: "medium", instances: 2 }),
        piece("db", "database", 10),
      ],
    });
    const json = designToScenario(d);
    const scenario = parseScenario(json);
    expect(scenario.sizes["app"]).toBe("medium");
    expect(scenario.positions["app"]).toEqual({ x: 1.5, y: -1 });
    expect(scenario.clients[0]!.to).toBe("lb");
    expect((json as { service: string }).service).toBe("bakery-orders");
  });

  it("round-trip: saving and loading gives the same design", () => {
    const d = bakery({
      pieces: [
        piece("lb", "load-balancer", 2),
        piece("app", "server", 6, 3, { size: "large" }),
        piece("db", "database", 10),
      ],
    });
    expect(scenarioToDesign(designToScenario(d))).toEqual(d);
  });

  it("loads any shipped scenario, keeping what build mode does not edit", () => {
    const d = scenarioToDesign(missingIndex);
    expect(d.pieces.map((p) => p.id)).toEqual(["lb", "app", "db"]);
    expect(d.pieces[0]!.tile.u).toBe(2);
    expect(d.pieces.find((p) => p.id === "db")!.extra).toMatchObject({
      indexed: false,
    });
    expect(d.clients[0]!.to).toBe("lb");
    // Saved again, it runs the same as the file.
    const back = parseScenario(designToScenario(d));
    expect(back.topology).toEqual(parseScenario(missingIndex).topology);
    expect(
      scenarioToDesign(uploadsQueue).cables.some((c) => c.mode === "async"),
    ).toBe(true);
  });

  it("refuses a broken file with what is wrong", () => {
    expect(() => scenarioToDesign({ nodes: [] })).toThrow();
  });
});

describe("designChange", () => {
  it("says what the player changed, in plain words", () => {
    const before = bakery();
    expect(designChange(null, before)).toBe(
      "added a load balancer, added 3 app servers and added a database",
    );
    const more = {
      ...before,
      pieces: before.pieces.map((p) =>
        p.id === "app" ? { ...p, instances: 4 } : p,
      ),
    };
    expect(designChange(before, more)).toBe("ran app on 4 instances (was 3)");
    const cached = {
      ...before,
      pieces: [...before.pieces, piece("cache", "cache", 8, 2)],
      cables: [
        ...before.cables,
        { from: "app", to: "cache", mode: "sync" as const },
      ],
    };
    expect(designChange(before, cached)).toBe(
      "added a cache and connected app to cache",
    );
    expect(designChange(cached, before)).toBe(
      "removed cache and unplugged app from cache",
    );
    expect(designChange(before, before)).toBe("rebuilt the room");
  });
});
