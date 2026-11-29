// The postmortem of a level's day, generated from the run's record: a
// timeline (what happened when, and what the player did), the cause of the
// trouble (or what kept it away) read from the busiest node at the worst
// moment, what helped (the player's changes followed by an improvement),
// and a lesson card with the real name of the concept. Pure, tested.
import { cardDefaults, lessonDefaults } from "@uptown/content";
import { clockLabel } from "@uptown/sim";
import type { Lesson, LevelResult, TimelineEntry } from "../worker-api";
import type { LevelEvent, LevelRules, RushScore, Verdict } from "./level";
import {
  errorShare,
  overGoal,
  type MessageState,
  type SecondSample,
} from "./messages";

/** Seconds a change of state must hold before the timeline mentions it. */
const SETTLE_SECONDS = 3;
/** Seconds before and after a player's change compared for "what helped". */
const BEFORE_SECONDS = 10;
const AFTER_FROM = 5;
const AFTER_TO = 20;
/** Most lines a timeline shows. */
const MAX_TIMELINE = 14;
/** A wait that never ends counts as this long when comparing, ms (a 30 s timeout). */
const NO_ANSWER_MS = 30_000;

/** Ms in plain words: "420 ms", "3.6 s". */
export function formatMs(ms: number | null): string {
  if (ms === null) return "no answer";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
}

export function formatPercent(share: number): string {
  const pct = share * 100;
  // One decimal under 10%, where rounding would hide a goal's line (1%).
  if (pct > 0 && pct < 10 && Math.abs(pct - Math.round(pct)) >= 0.05)
    return `${pct.toFixed(1)}%`;
  return `${Math.round(pct)}%`;
}

const dollars = (x: number) => `$${Math.round(x)}`;

/** A component kind in plain words: "the app servers", "the database". */
export function pieceName(kind: string, instances: number): string {
  const card = cardDefaults.cards.find((c) => c.component === kind);
  const name = (card?.name ?? kind).toLowerCase();
  return instances > 1 ? `the ${instances} ${name}s` : `the ${name}`;
}

/** What made a second bad: its failures first, then how far over the goal. */
function severity(s: SecondSample, goalMs: number): number {
  const over = overGoal(s, goalMs)
    ? Math.min(s.p99Ms ?? NO_ANSWER_MS, NO_ANSWER_MS) / goalMs
    : 0;
  return errorShare(s) * 100 + over;
}

/** The worst second of the day (the first of equals), or null if none was bad. */
export function worstSecond(
  samples: readonly SecondSample[],
  goalMs: number,
): SecondSample | null {
  let worst: SecondSample | null = null;
  for (const s of samples) {
    const v = severity(s, goalMs);
    if (v > 0 && (worst === null || v > severity(worst, goalMs))) worst = s;
  }
  return worst;
}

/** The busiest second of the day: the peak the design had to carry. */
export function peakSecond(
  samples: readonly SecondSample[],
): SecondSample | null {
  let peak: SecondSample | null = null;
  for (const s of samples) {
    if (
      s.busiest !== null &&
      (peak === null || s.busiest.utilization > peak.busiest!.utilization)
    )
      peak = s;
  }
  return peak;
}

/** What kind of ending it was, keyed as levels.json's lessons. */
export type Ending =
  | "won"
  | "recovered"
  | "saturation"
  | "waiting-downstream"
  | "database"
  | "lost-orders"
  | "over-budget";

/** Waiting on downstreams for more than this share of a thread's time is the main cost. */
const WAITING_MAINLY = 0.5;

/** The ending: why it was lost, or how it was won. */
export function ending(
  samples: readonly SecondSample[],
  rules: LevelRules,
  verdict: Verdict,
): Ending {
  const score = verdict.score;
  const goal = rules.messages.p99GoalMs;
  if (verdict.won) {
    const rush = samples.filter(
      (s) => s.second > rules.rushFromSecond && s.second <= rules.untilSecond,
    );
    return rush.some((s) => overGoal(s, goal) || errorShare(s) > 0)
      ? "recovered"
      : "won";
  }
  if (score !== null && !score.ordersSafe) return "lost-orders";
  const slow =
    verdict.by === "phone" ||
    score === null ||
    score.p99WithinShare < rules.p99WithinShare ||
    score.errorShare > rules.maxErrorShare;
  if (!slow) return "over-budget";
  const worst = worstSecond(samples, goal) ?? peakSecond(samples);
  const b = worst?.busiest;
  if (b === undefined || b === null) return "saturation";
  if (b.kind === "database") return "database";
  if (b.waitingShare > WAITING_MAINLY) return "waiting-downstream";
  return "saturation";
}

/** The lesson for an ending, from content. */
export function lessonFor(e: Ending, rules: LevelRules): Lesson {
  const id = rules.lessons[e];
  const lesson = id === undefined ? undefined : lessonDefaults[id];
  if (lesson === undefined) throw new Error(`No lesson for "${e}"`);
  return lesson;
}

/** How busy a piece was, in words: "74% busy", or "overloaded (2.2× what it could do)". */
export function busyText(utilization: number): string {
  return utilization <= 1
    ? `${formatPercent(utilization)} busy`
    : `overloaded (${utilization.toFixed(1)}× what it could do)`;
}

/** Below this failed share a second's failures go unmentioned. */
const MENTION_ERRORS = 0.005;

/**
 * The second the trouble is told at: of the bad seconds, the one whose
 * busiest node was busiest (where the load outran the design); else the
 * peak.
 */
export function troubleSecond(
  samples: readonly SecondSample[],
  goalMs: number,
): SecondSample | null {
  const bad = samples.filter(
    (s) => s.busiest !== null && severity(s, goalMs) > 0,
  );
  return peakSecond(bad.length > 0 ? bad : samples);
}

/** The cause in plain words, told at the trouble's peak (or the day's). */
export function cause(
  e: Ending,
  samples: readonly SecondSample[],
  rules: LevelRules,
  score: RushScore | null,
): string {
  const goal = rules.messages.p99GoalMs;
  const peak = peakSecond(samples);
  const at = (s: SecondSample) => clockLabel(s.minute);
  const busy = (s: SecondSample) => {
    const b = s.busiest!;
    return `${pieceName(b.kind, b.instances)} ${b.instances > 1 ? "were" : "was"} ${busyText(b.utilization)}`;
  };
  switch (e) {
    case "lost-orders":
      return (
        "The orders were written somewhere that can't keep them. A cache holds copies for speed, " +
        "may drop them at any time and has no transactions, so a paid order could vanish. " +
        "Orders need a database behind the app."
      );
    case "over-budget":
      return (
        `It ran well, but it cost ${dollars(score?.meanCostPerMonth ?? 0)} a month on average during the rush, ` +
        `over ${rules.info.citizen.name}'s ${dollars(rules.info.budgetPerMonth)}.` +
        (peak?.busiest
          ? ` At the peak ${busy(peak)}: there was room to run less.`
          : "")
      );
    case "won":
    case "recovered": {
      if (peak === null || peak.busiest === null) return "The day ran quietly.";
      return (
        `At the peak (${at(peak)}, ${Math.round(peak.offered)} requests a second) ${busy(peak)}. ` +
        `With threads to spare the line stayed short, and the p99 stayed near ${formatMs(peak.p99Ms)}.`
      );
    }
    default: {
      const t = troubleSecond(samples, goal);
      const worst = worstSecond(samples, goal);
      if (t === null || t.busiest === null) {
        return "The requests had nowhere to go.";
      }
      const b = t.busiest;
      const name = pieceName(b.kind, b.instances);
      const capacity = b.utilization > 0 ? b.arrivalRate / b.utilization : 0;
      const rate = Math.round(b.arrivalRate);
      const unit = b.kind === "database" ? "vCPUs" : "threads";
      const load =
        b.utilization > 1
          ? `At ${at(t)}, ${rate} requests a second reached ${name}, but ${b.instances > 1 ? "their" : "its"} ${b.servers} ${unit} could finish only about ${Math.round(capacity)} a second.`
          : `At ${at(t)}, ${rate} requests a second reached ${name}, and ${b.instances > 1 ? "they were" : "it was"} ${busyText(b.utilization)}: near the top, every small burst finds no ${unit === "vCPUs" ? "vCPU" : "thread"} free.`;
      const outcome =
        worst === null
          ? ""
          : ` p99 reached ${formatMs(worst.p99Ms)} at ${at(worst)}` +
            (errorShare(worst) > MENTION_ERRORS
              ? `, and ${formatPercent(errorShare(worst))} of requests failed.`
              : ".");
      if (e === "database") {
        return `${load} Every page waits for its queries, so the app's threads waited in line with them.${outcome}`;
      }
      if (e === "waiting-downstream") {
        return (
          `${load} Most of that was waiting: ${formatPercent(b.waitingShare)} of each thread's time went on calls ` +
          `to the pieces behind it, and a waiting thread can't take the next request.${outcome}`
        );
      }
      return `${load} The rest waited in line, and the line grew every second the load stayed over.${outcome}`;
    }
  }
}

function mean(xs: readonly number[]): number {
  return xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length;
}

/** The p99 to compare, a never-answered second counting as the timeout. */
const p99Of = (s: SecondSample) =>
  Math.min(s.p99Ms ?? NO_ANSWER_MS, NO_ANSWER_MS);

/** The player's changes that were followed by an improvement, in plain words. */
export function whatHelped(
  samples: readonly SecondSample[],
  events: readonly LevelEvent[],
  rules: LevelRules,
): string[] {
  const goal = rules.messages.p99GoalMs;
  const out: string[] = [];
  for (const ev of events) {
    if (ev.kind === "open") continue;
    const before = samples.filter(
      (s) => s.second > ev.second - BEFORE_SECONDS && s.second <= ev.second,
    );
    const after = samples.filter(
      (s) =>
        s.second > ev.second + AFTER_FROM && s.second <= ev.second + AFTER_TO,
    );
    if (before.length === 0 || after.length === 0) continue;
    const p99Before = mean(before.map(p99Of));
    const p99After = mean(after.map(p99Of));
    const errBefore = mean(before.map(errorShare));
    const errAfter = mean(after.map(errorShare));
    const at = clockLabel(
      rules.day.startMinute + ev.second * rules.day.minutesPerSecond,
    );
    const what = ev.text.charAt(0).toUpperCase() + ev.text.slice(1);
    if (errBefore > rules.maxErrorShare && errAfter < errBefore / 2) {
      out.push(
        `${what} at ${at}: failures fell from ${formatPercent(errBefore)} to ${formatPercent(errAfter)}.`,
      );
    } else if (p99Before > goal && p99After < p99Before * 0.7) {
      out.push(
        `${what} at ${at}: p99 went from ${formatMs(p99Before)} to ${formatMs(p99After)}.`,
      );
    }
  }
  return out;
}

/** The day as a short timeline, oldest first. */
export function timeline(
  samples: readonly SecondSample[],
  events: readonly LevelEvent[],
  messages: MessageState,
  rules: LevelRules,
  verdict: Verdict,
): TimelineEntry[] {
  const goal = rules.messages.p99GoalMs;
  const entries: { second: number; entry: TimelineEntry }[] = [];
  const label = (second: number) =>
    clockLabel(rules.day.startMinute + second * rules.day.minutesPerSecond);
  const add = (second: number, text: string, tone: TimelineEntry["tone"]) =>
    entries.push({ second, entry: { at: label(second), text, tone } });

  for (const ev of events) {
    add(
      ev.second,
      ev.kind === "open" ? ev.text : `You ${ev.text}.`,
      ev.kind === "open" ? "info" : "action",
    );
  }
  const last = samples.at(-1);
  if (last !== undefined && last.second >= rules.rushFromSecond) {
    add(rules.rushFromSecond, "The lunch rush began.", "info");
  }

  // Slow and failing stretches, once they hold for SETTLE_SECONDS.
  let slow = false;
  let failing = false;
  let slowRun = 0;
  let quickRun = 0;
  let failRun = 0;
  let okRun = 0;
  for (const s of samples) {
    const over = overGoal(s, goal);
    slowRun = over ? slowRun + 1 : 0;
    quickRun = over ? 0 : quickRun + 1;
    const fails = errorShare(s) > rules.maxErrorShare;
    failRun = fails ? failRun + 1 : 0;
    okRun = fails ? 0 : okRun + 1;
    if (!slow && slowRun === SETTLE_SECONDS) {
      slow = true;
      add(
        s.second,
        `Pages got slow: p99 ${formatMs(s.p99Ms)}, over the ${formatMs(goal)} goal.`,
        "bad",
      );
    } else if (slow && quickRun === SETTLE_SECONDS) {
      slow = false;
      add(
        s.second,
        `Pages were quick again (p99 ${formatMs(s.p99Ms)}).`,
        "good",
      );
    }
    if (!failing && failRun === SETTLE_SECONDS) {
      failing = true;
      add(
        s.second,
        `Requests started failing: ${formatPercent(errorShare(s))} of them.`,
        "bad",
      );
    } else if (failing && okRun === SETTLE_SECONDS) {
      failing = false;
      add(s.second, "Failures stopped.", "good");
    }
  }

  // The rush's peak.
  const rush = samples.filter(
    (s) => s.second > rules.rushFromSecond && s.second <= rules.untilSecond,
  );
  const peak = rush.reduce<SecondSample | null>(
    (p, s) => (p === null || s.offered > p.offered ? s : p),
    null,
  );
  if (peak !== null && peak.busiest !== null) {
    add(
      peak.second,
      `The rush peaked at ${Math.round(peak.offered)} requests a second; ${pieceName(peak.busiest.kind, peak.busiest.instances)} ${busyText(peak.busiest.utilization)}.`,
      "info",
    );
  }

  // The citizen's messages about lost orders and the phone.
  const name = rules.info.citizen.name;
  for (const c of messages.chats) {
    const second = secondAt(c.at, rules);
    if (c.tone === "lost") add(second, `${name}: "${c.text}"`, "bad");
    if (c.tone === "phone") add(second, `${name} called: "${c.text}"`, "bad");
  }

  const end = last?.second ?? 0;
  if (verdict.by === "phone") {
    add(end, `${name} closed online orders for the day.`, "bad");
  } else {
    add(
      end,
      verdict.won
        ? "The rush was over, and the bakery kept up."
        : "The rush was over.",
      verdict.won ? "good" : "info",
    );
  }

  const sorted = entries
    .map((e, i) => ({ ...e, i }))
    .sort((a, b) => a.second - b.second || a.i - b.i)
    .map((e) => e.entry);
  if (sorted.length <= MAX_TIMELINE) return sorted;
  // Keep the first and the last lines, and the actions and troubles between.
  const keep = sorted.filter(
    (e, i) => i === 0 || i === sorted.length - 1 || e.tone !== "info",
  );
  return keep.slice(0, MAX_TIMELINE - 1).concat(keep.at(-1)!);
}

/** The second since opening of a clock label from this day. */
function secondAt(label: string, rules: LevelRules): number {
  const [h, m] = label.split(":").map(Number);
  return (h! * 60 + m! - rules.day.startMinute) / rules.day.minutesPerSecond;
}

/** The whole postmortem. */
export function postmortem(
  samples: readonly SecondSample[],
  events: readonly LevelEvent[],
  messages: MessageState,
  rules: LevelRules,
  verdict: Verdict,
): LevelResult {
  const e = ending(samples, rules, verdict);
  const score = verdict.score;
  const goal = rules.messages.p99GoalMs;
  const name = rules.info.citizen.name;
  const goals: LevelResult["goals"] =
    score === null
      ? []
      : [
          {
            label: "Orders never get lost",
            met: score.ordersSafe,
            detail: score.ordersSafe
              ? "Every order was kept in a database with transactions."
              : "Orders were written where they could vanish.",
          },
          {
            label: `Quick for the regulars (p99 under ${formatMs(goal)})`,
            met: score.p99WithinShare >= rules.p99WithinShare,
            detail: `Within the goal for ${formatPercent(score.p99WithinShare)} of the rush (needs ${formatPercent(rules.p99WithinShare)}).`,
          },
          {
            label: "Orders go through",
            met: score.errorShare <= rules.maxErrorShare,
            detail: `${formatPercent(score.errorShare)} of the rush's requests failed (at most ${formatPercent(rules.maxErrorShare)}).`,
          },
          {
            label: `Within ${name}'s budget`,
            met: score.meanCostPerMonth <= rules.info.budgetPerMonth,
            detail: `${dollars(score.meanCostPerMonth)} a month, budget ${dollars(rules.info.budgetPerMonth)}.`,
          },
        ];
  const helped = whatHelped(samples, events, rules);
  if (helped.length === 0 && verdict.won) {
    const peak = peakSecond(samples);
    if (peak?.busiest) {
      helped.push(
        `Your design from the opening: ${pieceName(peak.busiest.kind, peak.busiest.instances)} never passed ${formatPercent(peak.busiest.utilization)} busy.`,
      );
    }
  }
  return {
    won: verdict.won,
    headline: verdict.won
      ? `The bakery kept up with the lunch rush!`
      : verdict.by === "phone"
        ? `${name} closed online orders for the day.`
        : `The lunch rush was too much this time.`,
    goals,
    timeline: timeline(samples, events, messages, rules, verdict),
    cause: cause(e, samples, rules, score),
    helped,
    lesson: lessonFor(e, rules),
  };
}
