// Messages from the town: escalation, rate limits and combining, on
// synthetic seconds (the real runs are in level.test.ts).
import { describe, expect, it } from "vitest";
import {
  initialMessages,
  shownCall,
  shownGrumble,
  stepMessages,
  type MessageRules,
  type MessageState,
  type SecondSample,
} from "./messages";

const rules: MessageRules = {
  p99GoalMs: 800,
  minutesPerSecond: 2,
  grumble: { overGoalSeconds: 3, showSeconds: 6, cooldownSeconds: 10 },
  chat: {
    overGoalSeconds: 12,
    errorShare: 0.01,
    errorSeconds: 2,
    cooldownSeconds: 30,
  },
  phone: {
    errorShare: 0.05,
    errorSeconds: 4,
    timerSeconds: 30,
    clearShare: 0.01,
    clearSeconds: 5,
  },
  lines: {
    grumble: ["g1", "g2"],
    slow: ["s1", "s2"],
    errors: ["e1"],
    lost: ["l1", "l2"],
    recovered: ["r1"],
    phone: ["p1"],
    phoneResolved: ["pr1"],
    phoneMissed: ["pm1"],
  },
};

/** A second of the day: `p99` ms, `errors` as a share of 20 req/s. */
const second = (
  n: number,
  p99: number | null,
  errors = 0,
  ordersSafe = true,
): SecondSample => ({
  second: n,
  minute: 420 + 2 * n,
  offered: 20,
  throughput: 20 * (1 - errors),
  errors: 20 * errors,
  p99Ms: p99,
  costPerMonth: 200,
  ordersSafe,
  busiest: null,
});

/** Runs seconds from..to (inclusive) with the same sample shape. */
function run(
  state: MessageState,
  from: number,
  to: number,
  make: (n: number) => SecondSample,
): MessageState {
  let s = state;
  for (let n = from; n <= to; n++) s = stepMessages(s, make(n), rules);
  return s;
}

describe("grumbles", () => {
  it("start once the p99 has been over the goal for a few seconds, and fade", () => {
    let s = run(initialMessages, 1, 2, (n) => second(n, 1500));
    expect(shownGrumble(s)).toBeNull();
    s = run(s, 3, 3, (n) => second(n, 1500));
    expect(shownGrumble(s)).toEqual({ id: 1, text: "g1", count: 1 });
    // Quick again: the bubble fades after showSeconds.
    s = run(s, 4, 9, (n) => second(n, 300));
    expect(shownGrumble(s)).toBeNull();
  });

  it("are rate limited, and what the cooldown holds back counts up on the next one", () => {
    let s = run(initialMessages, 1, 3, (n) => second(n, 1500));
    s = run(s, 4, 12, (n) => second(n, 1500));
    // One bubble per cooldown: no second one yet.
    expect(s.lastGrumbleAt).toBe(3);
    s = run(s, 13, 13, (n) => second(n, 1500));
    expect(shownGrumble(s)).toMatchObject({ text: "g2", count: 10 });
  });

  it("no requests, no grumbles: an idle night is not slow", () => {
    const idle = { ...second(1, null), offered: 0, throughput: 0 };
    let s = initialMessages;
    for (let n = 1; n < 10; n++)
      s = stepMessages(s, { ...idle, second: n }, rules);
    expect(s.grumble).toBeNull();
  });
});

describe("chat from the citizen", () => {
  it("writes when it stays slow, combining the grumbles before it", () => {
    let s = run(initialMessages, 1, 11, (n) => second(n, 2000));
    expect(s.chats).toEqual([]);
    s = run(s, 12, 12, (n) => second(n, 2000));
    expect(s.chats).toEqual([
      { id: 2, at: "07:24", tone: "slow", text: "s1", complaints: 1 },
    ]);
  });

  it("writes at once about errors, at most once per cooldown, and says when it is quick again", () => {
    let s = run(initialMessages, 1, 2, (n) => second(n, 300, 0.02));
    expect(s.chats.map((c) => c.tone)).toEqual(["errors"]);
    s = run(s, 3, 31, (n) => second(n, 300, 0.02));
    expect(s.chats).toHaveLength(1);
    s = run(s, 32, 32, (n) => second(n, 300, 0.02));
    expect(s.chats).toHaveLength(2);
    // Errors stop: after the clear period, and the cooldown, "quick again".
    s = run(s, 33, 70, (n) => second(n, 300));
    expect(s.chats.map((c) => c.tone)).toEqual([
      "errors",
      "errors",
      "recovered",
    ]);
    expect(s.chats.at(-1)!.text).toBe("r1");
  });

  it("says when orders are lost, a limited number of times", () => {
    const s = run(initialMessages, 1, 200, (n) => second(n, 300, 0, false));
    expect(s.chats.map((c) => c.text)).toEqual(["l1", "l2"]);
  });
});

describe("the phone", () => {
  it("rings with a timer when errors climb, and holds chats back while it rings", () => {
    let s = run(initialMessages, 1, 4, (n) => second(n, 2000, 0.2));
    // An errors chat first (2 s), then the call (4 s).
    const call = shownCall(s)!;
    expect(call).toMatchObject({
      state: "ringing",
      text: "p1",
      at: "07:08",
      deadline: "08:08",
      secondsLeft: 30,
      timerSeconds: 30,
    });
    expect(s.chats.map((c) => c.tone)).toEqual(["errors", "phone"]);
    s = run(s, 5, 20, (n) => second(n, 2000, 0.2));
    expect(shownCall(s)!.secondsLeft).toBe(14);
    expect(s.chats).toHaveLength(2);
  });

  it("is resolved once errors stay down, with a word of relief", () => {
    let s = run(initialMessages, 1, 10, (n) => second(n, 2000, 0.2));
    s = run(s, 11, 15, (n) => second(n, 400));
    expect(shownCall(s)!.state).toBe("resolved");
    expect(s.chats.at(-1)).toMatchObject({ tone: "recovered", text: "pr1" });
    expect(s.missed).toBe(false);
  });

  it("is missed when the timer runs out: the level is lost", () => {
    const s = run(initialMessages, 1, 40, (n) => second(n, null, 1));
    expect(shownCall(s)!.state).toBe("missed");
    expect(s.missed).toBe(true);
    expect(s.chats.at(-1)).toMatchObject({ tone: "phone", text: "pm1" });
  });
});
