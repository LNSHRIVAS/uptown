// The level's HUD mappings and the lesson book's storage.
import { describe, expect, it } from "vitest";
import type { ChatMessage, LevelGoals, LevelInfo } from "../../worker-api";
import {
  addLesson,
  BOOK_KEY,
  loadBook,
  parseBook,
  saveBook,
  type BookEntry,
  type BookStorage,
} from "./lessonBook";
import {
  complaintsNote,
  goalChips,
  phoneShareLeft,
  recentChats,
  rushBand,
} from "./levelView";

const goals = (more: Partial<LevelGoals> = {}): LevelGoals => ({
  p99GoalMs: 800,
  p99Ms: 342,
  p99WithinShare: null,
  errorShare: null,
  costPerMonth: 204.4,
  budgetPerMonth: 250,
  ordersSafe: true,
  ...more,
});

describe("goal chips", () => {
  it("say how the run stands against each goal", () => {
    expect(goalChips(goals()).map((c) => [c.id, c.value, c.state])).toEqual([
      ["quick", "342 ms / 800 ms", "ok"],
      ["budget", "$204 / $250", "ok"],
      ["orders", "safe", "ok"],
    ]);
    const bad = goalChips(
      goals({ p99Ms: 3600, costPerMonth: 260, ordersSafe: false }),
    );
    expect(bad.map((c) => [c.value, c.state])).toEqual([
      ["3.6 s / 800 ms", "bad"],
      ["$260 / $250", "bad"],
      ["at risk", "bad"],
    ]);
    expect(goalChips(goals({ p99Ms: null }))[0]).toMatchObject({
      value: "— / 800 ms",
      state: "idle",
    });
    expect(goalChips(goals({ p99WithinShare: 0.95 }))[0]!.title).toMatch(
      /95% of the rush/,
    );
  });
});

describe("the day's bar", () => {
  it("marks the lunch rush on the day", () => {
    const info = {
      opensAt: "07:00",
      closesAt: "21:00",
      rushFrom: "11:30",
      until: "14:00",
    } as LevelInfo;
    const band = rushBand(info);
    expect(band.from).toBeCloseTo(270 / 840);
    expect(band.to).toBeCloseTo(420 / 840);
  });
});

describe("chat and phone", () => {
  const chat = (id: number, complaints = 0): ChatMessage => ({
    id,
    at: "12:00",
    tone: "slow",
    text: "",
    complaints,
  });
  it("shows the last few chats and the complaints combined into one", () => {
    expect(
      recentChats(
        [1, 2, 3, 4].map((i) => chat(i)),
        3,
      ).map((c) => c.id),
    ).toEqual([2, 3, 4]);
    expect(complaintsNote(chat(1))).toBeNull();
    expect(complaintsNote(chat(1, 1))).toBe("a customer grumbled too");
    expect(complaintsNote(chat(1, 4))).toBe("4 customers grumbled too");
  });
  it("runs the phone's timer down", () => {
    const call = {
      id: 1,
      state: "ringing" as const,
      text: "",
      at: "12:00",
      deadline: "13:00",
      secondsLeft: 15,
      timerSeconds: 30,
    };
    expect(phoneShareLeft(call)).toBe(0.5);
    expect(phoneShareLeft({ ...call, state: "resolved" })).toBe(0);
  });
});

describe("the lesson book", () => {
  const entry = (id: string, won: boolean, earned: string): BookEntry => ({
    lesson: { id, concept: id, title: "t", body: ["b"], source: "s" },
    level: "Level",
    won,
    earned,
  });

  it("adds new lessons at the end and keeps a lesson's first date, upgrading a win", () => {
    let book = addLesson([], entry("queueing", false, "2026-11-01"));
    book = addLesson(book, entry("headroom", true, "2026-11-02"));
    book = addLesson(book, entry("queueing", true, "2026-11-03"));
    expect(book.map((e) => [e.lesson.id, e.won, e.earned])).toEqual([
      ["queueing", true, "2026-11-01"],
      ["headroom", true, "2026-11-02"],
    ]);
  });

  it("survives broken, missing and blocked storage", () => {
    expect(parseBook(null)).toEqual([]);
    expect(parseBook("{nope")).toEqual([]);
    expect(parseBook('[{"lesson":1}]')).toEqual([]);
    const blocked: BookStorage = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceeded");
      },
    };
    expect(loadBook(blocked)).toEqual([]);
    expect(saveBook([], blocked)).toBe(false);
    expect(loadBook(null)).toEqual([]);
  });

  it("round-trips through storage", () => {
    const store = new Map<string, string>();
    const storage: BookStorage = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => void store.set(k, v),
    };
    const book = [entry("transactions", false, "2026-11-29")];
    expect(saveBook(book, storage)).toBe(true);
    expect(store.has(BOOK_KEY)).toBe(true);
    expect(loadBook(storage)).toEqual(book);
  });
});
