// A level's day, in the worker: the citizen's request and goals from
// content, the town's day as the service's traffic, and the run's record
// one simulated second at a time (samples), from which the messages
// (messages.ts), the verdict (judge) and the postmortem (postmortem.ts)
// are generated. Pure functions over plain data; the controller holds the
// state and feeds it each tick's snapshot.
import {
  componentDefaults,
  levelDefaults,
  serviceDefaults,
  type LevelDefaults,
} from "@uptown/content";
import {
  busiestRoutine,
  clockLabel,
  clockMinutes,
  serversOf,
  serviceVisitsFromContent,
  simSecondsAt,
  townDayFromContent,
  townMinute,
  type NodeInstance,
  type ServiceVisits,
  type Snapshot,
  type TownDay,
} from "@uptown/sim";
import type {
  LevelClock,
  LevelGoals,
  LevelInfo,
  LevelPhase,
  LevelResult,
} from "../worker-api";
import {
  errorShare,
  initialMessages,
  overGoal,
  stepMessages,
  type BusiestNode,
  type MessageRules,
  type MessageState,
  type SecondSample,
} from "./messages";
import { postmortem } from "./postmortem";

/** Everything a level's run is judged by, as plain numbers. */
export interface LevelRules {
  readonly info: LevelInfo;
  readonly day: TownDay;
  readonly visits: ServiceVisits;
  readonly messages: MessageRules;
  /** The rush, in simulated seconds since opening. */
  readonly rushFromSecond: number;
  readonly untilSecond: number;
  readonly p99WithinShare: number;
  readonly maxErrorShare: number;
  /** Lesson ids by kind of ending (content's levels.json). */
  readonly lessons: Readonly<Record<string, string>>;
}

function levelOf(id: string): LevelDefaults {
  const level = levelDefaults[id];
  if (level === undefined) {
    throw new Error(
      `Unknown level "${id}"; expected one of ${Object.keys(levelDefaults).join(", ")}`,
    );
  }
  return level;
}

/** A level's request card and goals, from content. */
export function levelInfo(id: string): LevelInfo {
  const level = levelOf(id);
  const day = townDayFromContent();
  const goal = level.needs.find((n) => n.p99GoalMs !== undefined);
  if (goal?.p99GoalMs === undefined) {
    throw new Error(`Level "${id}" has no p99 goal`);
  }
  return {
    id: level.id,
    number: level.number,
    title: level.title,
    service: level.service,
    serviceName: serviceDefaults[level.service]?.name ?? level.service,
    cards: level.cards,
    citizen: level.citizen,
    request: level.request,
    needs: level.needs.map((n) => ({
      id: n.id,
      text: n.text,
      detail: n.detail,
    })),
    budgetPerMonth: level.budgetPerMonth.value,
    p99GoalMs: goal.p99GoalMs.value,
    opensAt: clockLabel(day.startMinute),
    closesAt: clockLabel(day.endMinute),
    rushFrom: level.win.rushFrom,
    until: level.win.until,
  };
}

/** A level's rules, from content. */
export function levelRules(id: string): LevelRules {
  const level = levelOf(id);
  const info = levelInfo(id);
  const day = townDayFromContent();
  const n = (rule: Readonly<Record<string, { value: number }>>, k: string) => {
    const v = rule[k]?.value;
    if (v === undefined) throw new Error(`Level "${id}" has no ${k}`);
    return v;
  };
  const { grumble, chat, phone, lines } = level.messages;
  return {
    info,
    day,
    visits: serviceVisitsFromContent(level.service),
    messages: {
      p99GoalMs: info.p99GoalMs,
      minutesPerSecond: day.minutesPerSecond,
      grumble: {
        overGoalSeconds: n(grumble, "overGoalSeconds"),
        showSeconds: n(grumble, "showSeconds"),
        cooldownSeconds: n(grumble, "cooldownSeconds"),
      },
      chat: {
        overGoalSeconds: n(chat, "overGoalSeconds"),
        errorShare: n(chat, "errorShare"),
        errorSeconds: n(chat, "errorSeconds"),
        cooldownSeconds: n(chat, "cooldownSeconds"),
      },
      phone: {
        errorShare: n(phone, "errorShare"),
        errorSeconds: n(phone, "errorSeconds"),
        timerSeconds: n(phone, "timerSeconds"),
        clearShare: n(phone, "clearShare"),
        clearSeconds: n(phone, "clearSeconds"),
      },
      lines,
    },
    rushFromSecond: simSecondsAt(day, clockMinutes(level.win.rushFrom)),
    untilSecond: simSecondsAt(day, clockMinutes(level.win.until)),
    p99WithinShare: level.win.p99WithinShare.value,
    maxErrorShare: level.win.maxErrorShare.value,
    lessons: level.lessons,
  };
}

/** Something that happened during the day, for the postmortem's timeline. */
export interface LevelEvent {
  /** Simulated seconds since opening. */
  readonly second: number;
  readonly kind: "open" | "rebuild" | "action";
  readonly text: string;
}

/** A level's day as the worker keeps it. Plain, immutable data. */
export interface LevelRun {
  readonly phase: LevelPhase;
  /** One per simulated second since the shop opened. */
  readonly samples: readonly SecondSample[];
  readonly messages: MessageState;
  readonly events: readonly LevelEvent[];
  readonly result: LevelResult | null;
  /** The second being gathered: sums over its ticks. */
  readonly acc: {
    readonly ticks: number;
    readonly offered: number;
    readonly throughput: number;
    readonly errors: number;
  };
}

const emptyAcc = { ticks: 0, offered: 0, throughput: 0, errors: 0 };

/** A level before the shop opens. */
export function briefing(): LevelRun {
  return {
    phase: "briefing",
    samples: [],
    messages: initialMessages,
    events: [],
    result: null,
    acc: emptyAcc,
  };
}

/** A fresh day, the shop just opened. */
export function openDay(text: string): LevelRun {
  return {
    ...briefing(),
    phase: "open",
    events: [{ second: 0, kind: "open", text }],
  };
}

/** Adds an event (a rebuild, an action) at a second of the day. */
export function addEvent(run: LevelRun, event: LevelEvent): LevelRun {
  return { ...run, events: [...run.events, event] };
}

/** The busiest node of a snapshot, with what the postmortem needs of it. */
export function busiestNode(
  snapshot: Snapshot,
  nodes: readonly NodeInstance[],
): BusiestNode | null {
  let best: BusiestNode | null = null;
  for (const m of snapshot.nodes) {
    const node = nodes.find((n) => n.id === m.nodeId);
    if (node === undefined) continue;
    if (best !== null && m.utilization <= best.utilization) continue;
    best = {
      id: m.nodeId,
      kind: node.spec.id,
      instances: node.instances,
      servers: serversOf(node),
      utilization: m.utilization,
      arrivalRate: m.arrivalRate,
      waitingShare:
        m.effectiveServiceMs > 0 ? m.downstreamMs / m.effectiveServiceMs : 0,
    };
  }
  return best;
}

/**
 * The run after one more tick, at `daySeconds` since opening (the tick's
 * end). Each whole second closes a sample, steps the messages and judges
 * the day; once judged, it records nothing more.
 */
export function recordTick(
  run: LevelRun,
  rules: LevelRules,
  snapshot: Snapshot,
  daySeconds: number,
  nodes: readonly NodeInstance[],
  ordersSafe: boolean,
): LevelRun {
  if (run.phase !== "open") return run;
  const acc = {
    ticks: run.acc.ticks + 1,
    offered: run.acc.offered + snapshot.totals.offeredRate,
    throughput: run.acc.throughput + snapshot.totals.throughput,
    errors: run.acc.errors + snapshot.totals.errorRate,
  };
  const second = Math.round(daySeconds);
  if (Math.abs(daySeconds - second) > 1e-6 || second <= 0) {
    return { ...run, acc };
  }
  const sample: SecondSample = {
    second,
    minute: townMinute(rules.day, second),
    offered: acc.offered / acc.ticks,
    throughput: acc.throughput / acc.ticks,
    errors: acc.errors / acc.ticks,
    p99Ms: snapshot.totals.p99Ms,
    costPerMonth: snapshot.totals.costPerMonth,
    ordersSafe,
    busiest: busiestNode(snapshot, nodes),
  };
  const samples = [...run.samples, sample];
  const messages = stepMessages(run.messages, sample, rules.messages);
  const next: LevelRun = {
    ...run,
    samples,
    messages,
    acc: emptyAcc,
  };
  const verdict = judge(samples, messages, rules);
  if (verdict === null) return next;
  return {
    ...next,
    phase: verdict.won ? "won" : "lost",
    result: postmortem(samples, next.events, messages, rules, verdict),
  };
}

/** The rush's samples so far. */
export function rushSamples(
  samples: readonly SecondSample[],
  rules: LevelRules,
): SecondSample[] {
  return samples.filter(
    (s) => s.second > rules.rushFromSecond && s.second <= rules.untilSecond,
  );
}

/** How the rush went, against each goal. */
export interface RushScore {
  /** Share of the rush's seconds within the p99 goal. */
  readonly p99WithinShare: number;
  /** Share of the rush's requests that failed. */
  readonly errorShare: number;
  /** Mean cost per month over the rush (what it costs, prorated). */
  readonly meanCostPerMonth: number;
  /** Every second of the rush kept the orders safe. */
  readonly ordersSafe: boolean;
}

export function rushScore(
  samples: readonly SecondSample[],
  rules: LevelRules,
): RushScore | null {
  const rush = rushSamples(samples, rules);
  if (rush.length === 0) return null;
  const within = rush.filter(
    (s) => !overGoal(s, rules.messages.p99GoalMs),
  ).length;
  const offered = rush.reduce((a, s) => a + s.offered, 0);
  const errors = rush.reduce((a, s) => a + s.errors, 0);
  return {
    p99WithinShare: within / rush.length,
    errorShare: offered > 0 ? errors / offered : 0,
    meanCostPerMonth:
      rush.reduce((a, s) => a + s.costPerMonth, 0) / rush.length,
    ordersSafe: rush.every((s) => s.ordersSafe),
  };
}

/** Why the day ended. */
export interface Verdict {
  readonly won: boolean;
  /** "phone": the phone's timer ran out; "judged": the rush is over. */
  readonly by: "phone" | "judged";
  readonly score: RushScore | null;
}

/**
 * The verdict once there is one: lost when the phone's timer ran out; at
 * the end of the rush, won when every goal was met (p99 within the goal
 * for enough of the rush, few errors, within budget, orders safe).
 */
export function judge(
  samples: readonly SecondSample[],
  messages: MessageState,
  rules: LevelRules,
): Verdict | null {
  if (messages.missed) {
    return { won: false, by: "phone", score: rushScore(samples, rules) };
  }
  const last = samples.at(-1);
  if (last === undefined || last.second < rules.untilSecond) return null;
  const score = rushScore(samples, rules);
  if (score === null) return null;
  return { won: goalsMet(score, rules), by: "judged", score };
}

export function goalsMet(score: RushScore, rules: LevelRules): boolean {
  return (
    score.p99WithinShare >= rules.p99WithinShare &&
    score.errorShare <= rules.maxErrorShare &&
    score.meanCostPerMonth <= rules.info.budgetPerMonth &&
    score.ordersSafe
  );
}

/** The town clock at a second since opening. */
export function levelClock(rules: LevelRules, second: number): LevelClock {
  const { day, visits } = rules;
  const minute = townMinute(day, second);
  return {
    label: clockLabel(minute),
    minute,
    period: busiestRoutine(day, visits, minute)?.name ?? null,
    dayProgress: Math.min(
      1,
      Math.max(
        0,
        (minute - day.startMinute) / (day.endMinute - day.startMinute),
      ),
    ),
  };
}

/** The goals as the HUD shows them now. */
export function levelGoals(
  run: LevelRun,
  rules: LevelRules,
  snapshot: Snapshot | null,
  ordersSafe: boolean,
): LevelGoals {
  const score = rushScore(run.samples, rules);
  return {
    p99GoalMs: rules.info.p99GoalMs,
    p99Ms: snapshot?.totals.p99Ms ?? null,
    p99WithinShare: score?.p99WithinShare ?? null,
    errorShare: score?.errorShare ?? null,
    costPerMonth: snapshot?.totals.costPerMonth ?? 0,
    budgetPerMonth: rules.info.budgetPerMonth,
    ordersSafe,
  };
}

/** The failed share of a second, re-exported for the postmortem. */
export { errorShare };

/** A component's display name, for messages. */
export function componentName(kind: string): string {
  return (
    (componentDefaults as Readonly<Record<string, { name: string }>>)[kind]
      ?.name ?? kind
  );
}
