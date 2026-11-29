// Messages from the town during a level, generated from the run one
// simulated second at a time. They escalate with the trouble:
//
// - a grumble bubble over the shop once the p99 has been over the goal for
//   a few seconds (customers waiting);
// - a chat message from the citizen when it stays slow, when errors show
//   up, or when orders are lost (the one rule-based check: the service's
//   requirements); and "it's quick again" once it recovers;
// - a ringing phone with a timer when errors climb: bring them down before
//   it runs out, or the level is lost.
//
// Each kind is rate limited (a cooldown) and what happens in between is
// combined: grumbles count up on the next bubble, complaints on the next
// chat, and the phone holds chats back while it rings. A pure reducer over
// plain data, fed per-second samples (level.ts), so a run's messages are
// deterministic and tested on real runs.
import { clockLabel } from "@uptown/sim";
import type { ChatMessage, ChatTone, Grumble, PhoneCall } from "../worker-api";

/** One simulated second of a level's run, as the messages and the postmortem see it. */
export interface SecondSample {
  /** Simulated seconds since the shop opened, at the end of this second. */
  readonly second: number;
  /** Town minute at the end of this second. */
  readonly minute: number;
  /** Means over the second, req/s. */
  readonly offered: number;
  readonly throughput: number;
  readonly errors: number;
  /** The system p99 at the end of the second; null: no data. */
  readonly p99Ms: number | null;
  readonly costPerMonth: number;
  /** Whether the service's writes end at a store meeting its requirements. */
  readonly ordersSafe: boolean;
  /** The busiest node at the end of the second, if any. */
  readonly busiest: BusiestNode | null;
}

/** The busiest node in a second: where the trouble is, for the postmortem. */
export interface BusiestNode {
  readonly id: string;
  readonly kind: string;
  readonly instances: number;
  /** Requests it works on at once, all instances (threads, vCPUs). */
  readonly servers: number;
  readonly utilization: number;
  readonly arrivalRate: number;
  /** Share of its threads' time spent waiting on sync calls (D / S_eff). */
  readonly waitingShare: number;
}

/** The level's message thresholds and lines (content's levels.json, as plain numbers). */
export interface MessageRules {
  readonly p99GoalMs: number;
  /** Town minutes per simulated second, for the phone's deadline on the clock. */
  readonly minutesPerSecond: number;
  readonly grumble: {
    readonly overGoalSeconds: number;
    readonly showSeconds: number;
    readonly cooldownSeconds: number;
  };
  readonly chat: {
    readonly overGoalSeconds: number;
    readonly errorShare: number;
    readonly errorSeconds: number;
    readonly cooldownSeconds: number;
  };
  readonly phone: {
    readonly errorShare: number;
    readonly errorSeconds: number;
    readonly timerSeconds: number;
    readonly clearShare: number;
    readonly clearSeconds: number;
  };
  readonly lines: Readonly<Record<string, readonly string[]>>;
}

interface ActiveGrumble extends Grumble {
  readonly until: number;
}

interface ActiveCall extends PhoneCall {
  readonly deadlineAt: number;
}

/** What the messages remember between seconds. Plain, immutable data. */
export interface MessageState {
  readonly nextId: number;
  /** Seconds in a row over the p99 goal. */
  readonly overRun: number;
  /** Seconds in a row with errors past the chat's and the phone's thresholds. */
  readonly chatErrorRun: number;
  readonly phoneErrorRun: number;
  /** Seconds in a row with errors under the phone's clear share. */
  readonly clearRun: number;
  readonly grumble: ActiveGrumble | null;
  readonly lastGrumbleAt: number;
  /** Grumble seconds held back by the cooldown, for the next bubble. */
  readonly heldGrumbles: number;
  /** Bubbles since the last chat, combined into it as complaints. */
  readonly complaints: number;
  readonly lastChatAt: number;
  /** A complaint was sent and no "it's quick again" yet. */
  readonly troubled: boolean;
  readonly lostSent: number;
  readonly chats: readonly ChatMessage[];
  readonly phone: ActiveCall | null;
  /** Lines used so far by kind, to rotate through them. */
  readonly used: Readonly<Record<string, number>>;
  /** The phone's timer ran out: the level is lost. */
  readonly missed: boolean;
}

export const initialMessages: MessageState = {
  nextId: 1,
  overRun: 0,
  chatErrorRun: 0,
  phoneErrorRun: 0,
  clearRun: 0,
  grumble: null,
  lastGrumbleAt: -Infinity,
  heldGrumbles: 0,
  complaints: 0,
  lastChatAt: -Infinity,
  troubled: false,
  lostSent: 0,
  chats: [],
  phone: null,
  used: {},
  missed: false,
};

/** The failed share of what was offered in a sample (0 when nothing was). */
export function errorShare(s: SecondSample): number {
  return s.offered > 0 ? s.errors / s.offered : 0;
}

/**
 * Whether a second was over the p99 goal: its p99 is past it, or nothing
 * succeeded (no data) while requests came in.
 */
export function overGoal(s: SecondSample, goalMs: number): boolean {
  if (s.offered <= 0) return false;
  return s.p99Ms === null ? true : s.p99Ms > goalMs;
}

/** The next line of a kind, rotating; and the state with it used. */
function line(
  state: MessageState,
  rules: MessageRules,
  kind: string,
): [string, MessageState["used"]] {
  const lines = rules.lines[kind] ?? [];
  const n = state.used[kind] ?? 0;
  const text = lines.length === 0 ? "" : lines[n % lines.length]!;
  return [text, { ...state.used, [kind]: n + 1 }];
}

/** The messages after one more simulated second. */
export function stepMessages(
  state: MessageState,
  s: SecondSample,
  rules: MessageRules,
): MessageState {
  const now = s.second;
  const at = clockLabel(s.minute);
  const share = errorShare(s);
  const over = overGoal(s, rules.p99GoalMs);
  let next: MessageState = {
    ...state,
    overRun: over ? state.overRun + 1 : 0,
    chatErrorRun: share > rules.chat.errorShare ? state.chatErrorRun + 1 : 0,
    phoneErrorRun: share > rules.phone.errorShare ? state.phoneErrorRun + 1 : 0,
    clearRun: share < rules.phone.clearShare ? state.clearRun + 1 : 0,
  };
  if (next.missed) return next;

  // Grumbles: customers waiting past the goal.
  if (next.grumble !== null && now >= next.grumble.until) {
    next = { ...next, grumble: null };
  }
  if (next.overRun >= rules.grumble.overGoalSeconds) {
    if (now - next.lastGrumbleAt >= rules.grumble.cooldownSeconds) {
      const [text, used] = line(next, rules, "grumble");
      next = {
        ...next,
        used,
        grumble: {
          id: next.nextId,
          text,
          count: 1 + next.heldGrumbles,
          until: now + rules.grumble.showSeconds,
        },
        nextId: next.nextId + 1,
        lastGrumbleAt: now,
        heldGrumbles: 0,
        complaints: next.complaints + 1,
      };
    } else {
      next = { ...next, heldGrumbles: next.heldGrumbles + 1 };
    }
  }

  // The phone: errors climbing.
  const call = next.phone;
  if (call !== null && call.state === "ringing") {
    if (next.clearRun >= rules.phone.clearSeconds) {
      const [text, used] = line(next, rules, "phoneResolved");
      next = {
        ...next,
        used,
        phone: { ...call, state: "resolved", secondsLeft: 0 },
        troubled: false,
      };
      next = chat(next, "recovered", text, at, now);
    } else if (now >= call.deadlineAt) {
      const [text, used] = line(next, rules, "phoneMissed");
      next = {
        ...next,
        used,
        phone: { ...call, state: "missed", secondsLeft: 0 },
        missed: true,
      };
      return chat(next, "phone", text, at, now);
    } else {
      next = {
        ...next,
        phone: { ...call, secondsLeft: call.deadlineAt - now },
      };
    }
    // While it rings, chats wait: the call says it all.
    return next;
  }
  if (next.phoneErrorRun >= rules.phone.errorSeconds) {
    const [text, used] = line(next, rules, "phone");
    const deadlineAt = now + rules.phone.timerSeconds;
    next = chat(next, "phone", text, at, now);
    return {
      ...next,
      used,
      troubled: true,
      phone: {
        id: next.nextId,
        state: "ringing",
        text,
        at,
        deadline: clockLabel(
          s.minute + rules.phone.timerSeconds * rules.minutesPerSecond,
        ),
        secondsLeft: rules.phone.timerSeconds,
        timerSeconds: rules.phone.timerSeconds,
        deadlineAt,
      },
      nextId: next.nextId + 1,
    };
  }

  // Chats: the citizen writes, at most once per cooldown.
  const tone = chatTone(next, s, rules);
  if (tone !== null && now - next.lastChatAt >= rules.chat.cooldownSeconds) {
    const [text, used] = line(next, rules, tone);
    next = { ...next, used };
    if (tone === "lost") next = { ...next, lostSent: next.lostSent + 1 };
    // Lost orders are not something that "recovers" by itself.
    if (tone !== "lost") next = { ...next, troubled: tone !== "recovered" };
    next = chat(next, tone, text, at, now);
  }
  return next;
}

/** What the citizen would write about now, if anything, most urgent first. */
function chatTone(
  state: MessageState,
  s: SecondSample,
  rules: MessageRules,
): ChatTone | null {
  if (state.chatErrorRun >= rules.chat.errorSeconds) return "errors";
  const lost = rules.lines["lost"] ?? [];
  if (!s.ordersSafe && s.offered > 0 && state.lostSent < lost.length)
    return "lost";
  if (state.overRun >= rules.chat.overGoalSeconds) return "slow";
  if (
    state.troubled &&
    state.overRun === 0 &&
    state.chatErrorRun === 0 &&
    state.clearRun >= rules.phone.clearSeconds
  )
    return "recovered";
  return null;
}

function chat(
  state: MessageState,
  tone: ChatTone,
  text: string,
  at: string,
  now: number,
): MessageState {
  const message: ChatMessage = {
    id: state.nextId,
    at,
    tone,
    text,
    complaints: tone === "recovered" ? 0 : state.complaints,
  };
  return {
    ...state,
    chats: [...state.chats, message],
    nextId: state.nextId + 1,
    lastChatAt: now,
    complaints: 0,
  };
}

/** The grumble to show, without its timer. */
export function shownGrumble(state: MessageState): Grumble | null {
  if (state.grumble === null) return null;
  const { id, text, count } = state.grumble;
  return { id, text, count };
}

/** The latest call, without its internal deadline. */
export function shownCall(state: MessageState): PhoneCall | null {
  if (state.phone === null) return null;
  const p = state.phone;
  return {
    id: p.id,
    state: p.state,
    text: p.text,
    at: p.at,
    deadline: p.deadline,
    secondsLeft: p.secondsLeft,
    timerSeconds: p.timerSeconds,
  };
}
