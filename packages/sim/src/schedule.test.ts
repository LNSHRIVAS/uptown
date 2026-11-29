// The town's day: traffic from residents' routines, a compressed clock.
import { levelDefaults, serviceDefaults, townDefaults } from "@uptown/content";
import { describe, expect, it } from "vitest";
import { rateAt } from "./clients";
import {
  busiestRoutine,
  clockLabel,
  clockMinutes,
  routineDensity,
  serviceVisitsFromContent,
  simSecondsAt,
  townDayFromContent,
  townMinute,
  townRate,
  townRateCurve,
  type Routine,
} from "./schedule";

const day = townDayFromContent();
const bakery = serviceVisitsFromContent("bakery-orders");

describe("clock", () => {
  it("reads and writes HH:MM", () => {
    expect(clockMinutes("07:00")).toBe(420);
    expect(clockMinutes("12:30")).toBe(750);
    expect(clockLabel(750)).toBe("12:30");
    expect(clockLabel(425.9)).toBe("07:05");
    expect(() => clockMinutes("noon")).toThrow(/HH:MM/);
    expect(() => clockMinutes("12:75")).toThrow();
  });

  it("starts the day at simulated second 0 and runs two town minutes a second", () => {
    expect(day.startMinute).toBe(clockMinutes("07:00"));
    expect(townMinute(day, 0)).toBe(420);
    expect(townMinute(day, 30)).toBe(480); // 08:00
    expect(simSecondsAt(day, clockMinutes("14:00"))).toBe(210);
  });
});

describe("routineDensity", () => {
  const r: Routine = { id: "r", name: "R", from: 0, peak: 60, to: 90 };
  it("is a triangle with area 1 over its window", () => {
    let area = 0;
    for (let m = 0; m < 90; m += 0.01) area += routineDensity(r, m) * 0.6; // 0.01 min = 0.6 s
    expect(area).toBeCloseTo(1, 3);
    expect(routineDensity(r, 60)).toBeCloseTo(2 / (90 * 60));
    expect(routineDensity(r, -1)).toBe(0);
    expect(routineDensity(r, 91)).toBe(0);
  });
});

describe("the bakery's day", () => {
  const at = (hhmm: string) => townRate(day, bakery, clockMinutes(hhmm));

  it("is quiet in the morning, rushes at lunch and bumps in the evening", () => {
    expect(at("08:00")).toBeLessThan(6);
    expect(at("08:00")).toBeGreaterThan(2);
    expect(at("10:45")).toBeLessThan(2);
    // The lunch rush peaks at the bakery's lunchtime rate (missing-index.json's 35 req/s).
    expect(at("12:30")).toBeGreaterThan(30);
    expect(at("12:30")).toBeLessThan(38);
    expect(at("18:30")).toBeGreaterThan(at("16:00"));
    expect(at("18:30")).toBeLessThan(at("12:30") / 2);
    expect(at("21:00")).toBe(0);
  });

  it("a visit's requests add up: the day's total is residents × shares × requests a visit", () => {
    // Integrate over the whole day, one town second at a time (in minutes).
    let total = 0;
    for (let m = 0; m < 24 * 60; m += 1 / 60) total += townRate(day, bakery, m);
    const expected =
      day.residents *
      bakery.requestsPerVisit *
      Object.values(bakery.shares).reduce((a, b) => a + b, 0);
    expect(total / expected).toBeCloseTo(1, 2);
  });

  it("the piecewise curve is exact at every town minute", () => {
    const curve = townRateCurve(day, bakery);
    for (let s = 0; s <= 420; s += 2.5) {
      expect(rateAt(curve, s)).toBeCloseTo(
        townRate(day, bakery, townMinute(day, s)),
        9,
      );
    }
  });

  it("shifted by an offset, carries on from that time of day", () => {
    const curve = townRateCurve(day, bakery, 150);
    expect(rateAt(curve, 0)).toBeCloseTo(
      townRate(day, bakery, townMinute(day, 150)),
      9,
    );
    expect(rateAt(curve, 30)).toBeCloseTo(
      townRate(day, bakery, townMinute(day, 180)),
      9,
    );
  });

  it("names the routine sending the most traffic", () => {
    expect(busiestRoutine(day, bakery, clockMinutes("08:00"))?.id).toBe(
      "morning",
    );
    expect(busiestRoutine(day, bakery, clockMinutes("12:30"))?.id).toBe(
      "lunch",
    );
    expect(busiestRoutine(day, bakery, clockMinutes("23:00"))).toBeNull();
  });
});

describe("content", () => {
  it("every town and visit number explains itself", () => {
    expect(townDefaults.residents.source.length).toBeGreaterThan(20);
    for (const r of townDefaults.routines)
      expect(r.reason.length).toBeGreaterThan(10);
    const d = serviceDefaults["bakery-orders"]!.day!;
    expect(d.requestsPerVisit.source.length).toBeGreaterThan(20);
    for (const id of Object.keys(d.visits)) {
      expect(day.routines.map((r) => r.id)).toContain(id);
      expect(d.visits[id]!.reason.length).toBeGreaterThan(10);
    }
  });

  it("levels name real services, card sets and lessons, with reasons", async () => {
    const { lessonDefaults, unlocks } = await import("@uptown/content");
    for (const level of Object.values(levelDefaults)) {
      expect(serviceDefaults[level.service]?.day).toBeDefined();
      expect(unlocks.levels[level.cards]).toBeDefined();
      expect(level.budgetPerMonth.reason.length).toBeGreaterThan(10);
      for (const id of Object.values(level.lessons))
        expect(lessonDefaults[id]).toBeDefined();
      for (const rule of [
        level.messages.grumble,
        level.messages.chat,
        level.messages.phone,
      ]) {
        for (const v of Object.values(rule))
          expect(v.reason.length).toBeGreaterThan(10);
      }
      expect(() => clockMinutes(level.win.rushFrom)).not.toThrow();
      expect(() => clockMinutes(level.win.until)).not.toThrow();
    }
    for (const lesson of Object.values(lessonDefaults)) {
      expect(lesson.concept.length).toBeGreaterThan(3);
      expect(lesson.source.length).toBeGreaterThan(20);
    }
  });
});
