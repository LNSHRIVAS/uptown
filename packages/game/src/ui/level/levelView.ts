// What the level's HUD shows, from the frame: the goal chips, the day's
// bar and the phone's countdown. Pure, tested; the components only lay
// these out.
import type {
  ChatMessage,
  LevelGoals,
  LevelInfo,
  PhoneCall,
} from "../../worker-api";

export type ChipState = "ok" | "bad" | "idle";

export interface GoalChip {
  readonly id: "quick" | "budget" | "orders";
  readonly label: string;
  readonly value: string;
  readonly state: ChipState;
  readonly title: string;
}

const ms = (x: number) =>
  x < 1000 ? `${Math.round(x)} ms` : `${(x / 1000).toFixed(1)} s`;

/** The goals as chips: p99 against the goal, cost against the budget, orders safe. */
export function goalChips(g: LevelGoals): GoalChip[] {
  const quick: GoalChip = {
    id: "quick",
    label: "Quick",
    value:
      g.p99Ms === null
        ? `— / ${ms(g.p99GoalMs)}`
        : `${ms(g.p99Ms)} / ${ms(g.p99GoalMs)}`,
    state: g.p99Ms === null ? "idle" : g.p99Ms <= g.p99GoalMs ? "ok" : "bad",
    title:
      g.p99WithinShare === null
        ? `p99 now, against the ${ms(g.p99GoalMs)} goal`
        : `p99 now, against the ${ms(g.p99GoalMs)} goal. Within it for ${Math.round(g.p99WithinShare * 100)}% of the rush so far.`,
  };
  const budget: GoalChip = {
    id: "budget",
    label: "Budget",
    value: `$${Math.round(g.costPerMonth)} / $${Math.round(g.budgetPerMonth)}`,
    state: g.costPerMonth <= g.budgetPerMonth ? "ok" : "bad",
    title: "What the data center costs a month, against the budget",
  };
  const orders: GoalChip = {
    id: "orders",
    label: "Orders",
    value: g.ordersSafe ? "safe" : "at risk",
    state: g.ordersSafe ? "ok" : "bad",
    title: g.ordersSafe
      ? "Orders end in a database with transactions"
      : "Orders don't end in a database with transactions: they can get lost",
  };
  return [quick, budget, orders];
}

/** Where the lunch rush sits on the day's bar, as fractions of the day. */
export function rushBand(info: LevelInfo): {
  readonly from: number;
  readonly to: number;
} {
  const m = (hhmm: string) => {
    const [h, mm] = hhmm.split(":").map(Number);
    return h! * 60 + mm!;
  };
  const start = m(info.opensAt);
  const span = m(info.closesAt) - start;
  return {
    from: (m(info.rushFrom) - start) / span,
    to: (m(info.until) - start) / span,
  };
}

/** The phone's timer as a share left (1: just rang). */
export function phoneShareLeft(call: PhoneCall): number {
  if (call.state !== "ringing" || call.timerSeconds <= 0) return 0;
  return Math.max(0, Math.min(1, call.secondsLeft / call.timerSeconds));
}

/** The chat messages to show: the last `n`, newest last. */
export function recentChats(
  chats: readonly ChatMessage[],
  n: number,
): readonly ChatMessage[] {
  return chats.slice(Math.max(0, chats.length - n));
}

/** "and 3 customers complained" under a chat, or null. */
export function complaintsNote(m: ChatMessage): string | null {
  if (m.complaints <= 0) return null;
  return m.complaints === 1
    ? "a customer grumbled too"
    : `${m.complaints} customers grumbled too`;
}
