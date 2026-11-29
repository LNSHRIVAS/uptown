// Level 1, Rosa's bakery, played through the worker on the real engine:
// the request, building, opening the shop, the town's day, the messages,
// the verdict and the postmortem. No scripted outcome: each ending comes
// from the run.
import { describe, expect, it } from "vitest";
import type { Design, DesignPiece, WorkerFrame } from "../worker-api";
import { createController, type Controller } from "./controller";

const piece = (
  id: string,
  kind: string,
  u: number,
  instances = 1,
): DesignPiece => ({
  id,
  kind,
  size: "small",
  instances,
  tile: { u, v: 0 },
});

/** door → app (× servers) → store. */
function shop(empty: Design, servers: number, store = "database"): Design {
  const storeId = store === "database" ? "db" : store;
  return {
    ...empty,
    pieces: [piece("app", "server", 3, servers), piece(storeId, store, 7)],
    cables: [{ from: "app", to: storeId, mode: "sync" }],
    clients: empty.clients.map((c) => ({ ...c, to: "app" })),
  };
}

function level(): { c: Controller; empty: Design } {
  const c = createController({
    scenarios: {},
    now: () => 0,
    schedule: () => () => {},
  });
  const empty = c.loadLevel("rosa-bakery");
  return { c, empty };
}

/** Steps until the clock reads `hhmm` or the day is judged. */
function playUntil(c: Controller, hhmm: string, max = 5_000): WorkerFrame {
  for (let i = 0; i < max; i++) {
    const f = c.frame();
    if (f.level!.result !== null || f.level!.clock.label >= hhmm) return f;
    c.step();
  }
  return c.frame();
}

/** Opens the shop with a design and plays the day out to its verdict. */
function playDay(design: Design): WorkerFrame {
  const { c } = level();
  c.startBuilding();
  c.loadDesign(design);
  c.openShop();
  return playUntil(c, "23:59");
}

describe("the request", () => {
  it("is Rosa's, with her needs in plain words and a budget", () => {
    const { c } = level();
    const info = c.getLevel("rosa-bakery");
    expect(info.citizen.name).toBe("Rosa");
    expect(info.needs.map((n) => n.text)).toEqual([
      "Orders must never get lost",
      "My regulars want it quick",
    ]);
    expect(info.p99GoalMs).toBe(800);
    expect(info.budgetPerMonth).toBe(250);
    expect(c.frame().level!.phase).toBe("briefing");
    expect(c.frame().level!.clock.label).toBe("07:00");
  });

  it("while building, the clock waits at opening time with the first trickle of traffic", () => {
    const { c, empty } = level();
    c.startBuilding();
    c.loadDesign(shop(empty, 1));
    for (let i = 0; i < 50; i++) c.step();
    const f = c.frame();
    expect(f.level!.phase).toBe("building");
    expect(f.level!.clock.label).toBe("07:00");
    const offered = f.snapshot!.totals.offeredRate;
    expect(offered).toBeGreaterThan(0.5);
    expect(offered).toBeLessThan(5);
  });
});

describe("a day at the bakery", () => {
  it("the clock runs two town minutes a second, from a quiet morning into the lunch rush", () => {
    const { c, empty } = level();
    c.startBuilding();
    c.loadDesign(shop(empty, 3));
    c.openShop();
    const morning = playUntil(c, "08:00");
    expect(morning.level!.clock.period).toBe("Quiet morning");
    expect(morning.snapshot!.totals.offeredRate).toBeLessThan(6);
    const lunch = playUntil(c, "12:30");
    expect(lunch.level!.clock.period).toBe("Lunch rush");
    expect(lunch.snapshot!.totals.offeredRate).toBeGreaterThan(30);
  });

  it("three app servers and a database survive the rush within budget: won, quietly", () => {
    const f = playDay(shop(level().empty, 3));
    const l = f.level!;
    expect(l.phase).toBe("won");
    expect(l.clock.label).toBe("14:00");
    expect(f.playing).toBe(false);
    expect(l.chats).toEqual([]);
    expect(l.phone).toBeNull();
    const r = l.result!;
    expect(r.won).toBe(true);
    expect(r.goals.every((g) => g.met)).toBe(true);
    expect(r.lesson.id).toBe("headroom");
    expect(r.cause).toMatch(/3 app servers were 7\d% busy/);
    expect(r.helped[0]).toMatch(/never passed 7\d% busy/);
  });

  it("two app servers melt at the peak: grumbles, a chat from Rosa, and a lost day with the queueing lesson", () => {
    const f = playDay(shop(level().empty, 2));
    const l = f.level!;
    expect(l.phase).toBe("lost");
    expect(l.chats.some((m) => m.tone === "slow")).toBe(true);
    // The chat combines the grumbles before it.
    expect(l.chats.find((m) => m.tone === "slow")!.complaints).toBeGreaterThan(
      0,
    );
    const r = l.result!;
    expect(r.goals.find((g) => g.label.startsWith("Quick"))!.met).toBe(false);
    expect(r.lesson.id).toBe("queueing");
    expect(r.lesson.concept).toMatch(/Queueing/);
    expect(r.cause).toMatch(
      /requests a second reached the 2 app servers, but their 6 threads could finish only about 30 a second/,
    );
    expect(r.cause).toMatch(/p99 reached \d\.\d s at 12:\d\d\.$/);
    expect(r.timeline.map((e) => e.text).join("\n")).toMatch(
      /Pages got slow[\s\S]*Pages were quick again/,
    );
  });

  it("one app server fails orders at the peak: Rosa phones with a timer, and the day is lost", () => {
    const { c, empty } = level();
    c.startBuilding();
    c.loadDesign(shop(empty, 1));
    c.openShop();
    let ringing: WorkerFrame | null = null;
    for (let i = 0; i < 5_000 && ringing === null; i++) {
      c.step();
      if (c.frame().level!.phone?.state === "ringing") ringing = c.frame();
    }
    expect(ringing).not.toBeNull();
    const call = ringing!.level!.phone!;
    expect(call.secondsLeft).toBe(call.timerSeconds);
    expect(ringing!.level!.clock.label >= "12:00").toBe(true);
    expect(ringing!.level!.chats.at(-1)!.tone).toBe("phone");
    // A chat before the call: slow first, then errors.
    expect(ringing!.level!.chats[0]!.tone).toBe("slow");
    const end = playUntil(c, "23:59");
    expect(end.level!.phase).toBe("lost");
    const r = end.level!.result!;
    expect(r.goals.find((g) => g.label === "Orders go through")!.met).toBe(
      false,
    );
    expect(r.cause).toMatch(/could finish only about 15 a second/);
    expect(r.cause).toMatch(/% of requests failed\.$/);
  });

  it("when the timer runs out with nothing fixed, Rosa closes online orders", () => {
    const { c, empty } = level();
    c.startBuilding();
    c.loadDesign(shop(empty, 3));
    c.openShop();
    playUntil(c, "12:00");
    c.act({ kind: "setDown", node: "app", down: true });
    const end = playUntil(c, "23:59");
    const l = end.level!;
    expect(l.phase).toBe("lost");
    expect(l.phone!.state).toBe("missed");
    // Rings once errors pass 5% for 4 s, then 30 s (an hour) to fix it.
    expect(l.phone!.at).toBe("12:08");
    expect(l.phone!.deadline).toBe("13:08");
    expect(l.clock.label).toBe("13:08");
    expect(l.result!.headline).toMatch(/Rosa closed online orders/);
    expect(l.result!.timeline.at(-1)!.text).toMatch(/closed online orders/);
    expect(l.result!.timeline.map((e) => e.text)).toContain(
      "You turned app off.",
    );
  });

  it("adding servers while the phone rings saves the day, and the postmortem says what helped", () => {
    const { c, empty } = level();
    c.startBuilding();
    c.loadDesign(shop(empty, 1));
    c.openShop();
    for (let i = 0; i < 5_000; i++) {
      c.step();
      if (c.frame().level!.phone?.state === "ringing") break;
    }
    c.act({ kind: "setInstances", node: "app", instances: 4 });
    const end = playUntil(c, "23:59");
    const l = end.level!;
    expect(l.phone!.state).toBe("resolved");
    expect(l.chats.some((m) => m.tone === "recovered")).toBe(true);
    const r = l.result!;
    expect(
      r.timeline.some((e) => e.text === "You set app to 4 instances."),
    ).toBe(true);
    expect(r.helped[0]).toMatch(
      /^Set app to 4 instances at \d\d:\d\d: failures fell from [\d.]+% to /,
    );
  });

  it("rebuilding mid-day carries the clock on and logs what changed", () => {
    const { c, empty } = level();
    c.startBuilding();
    c.loadDesign(shop(empty, 2));
    c.openShop();
    const before = playUntil(c, "11:00").level!.clock.minute;
    c.loadDesign(shop(empty, 3));
    const f = c.frame();
    expect(f.level!.phase).toBe("open");
    expect(f.level!.clock.minute).toBeCloseTo(before, 6);
    const end = playUntil(c, "23:59");
    expect(end.level!.phase).toBe("won");
    expect(end.level!.result!.timeline.map((e) => e.text)).toContain(
      "You ran app on 3 instances (was 2).",
    );
  });

  it("orders kept in a cache are lost: Rosa says so, and the lesson is transactions", () => {
    const f = playDay(shop(level().empty, 3, "cache"));
    const l = f.level!;
    expect(l.goals.ordersSafe).toBe(false);
    expect(l.chats[0]!.tone).toBe("lost");
    expect(l.phase).toBe("lost");
    expect(l.result!.lesson.concept).toBe("ACID transactions");
    expect(l.result!.goals[0]!.met).toBe(false);
  });

  it("over budget: a medium database runs fine but costs too much", () => {
    const empty = level().empty;
    const d = shop(empty, 3);
    const f = playDay({
      ...d,
      pieces: d.pieces.map((p) =>
        p.id === "db" ? { ...p, size: "medium" as const } : p,
      ),
    });
    const r = f.level!.result!;
    expect(r.won).toBe(false);
    expect(r.goals.find((g) => g.label.startsWith("Within"))!.met).toBe(false);
    expect(r.lesson.id).toBe("right-sizing");
  });

  it("advance runs many ticks at once and stops at the verdict", () => {
    const { c, empty } = level();
    c.startBuilding();
    c.loadDesign(shop(empty, 3));
    c.openShop();
    c.advance(300);
    expect(c.frame().level!.clock.label).toBe("08:00");
    expect(c.frame().playing).toBe(false);
    c.advance(10_000);
    expect(c.frame().level!.phase).toBe("won");
    expect(c.frame().level!.clock.label).toBe("14:00");
  });

  it("retry starts the same design from opening time with a fresh day", () => {
    const { c, empty } = level();
    c.startBuilding();
    c.loadDesign(shop(empty, 2));
    c.openShop();
    playUntil(c, "23:59");
    c.retryDay();
    const f = c.frame();
    expect(f.level!.phase).toBe("open");
    expect(f.level!.clock.label).toBe("07:00");
    expect(f.level!.chats).toEqual([]);
    expect(f.level!.result).toBeNull();
  });
});
