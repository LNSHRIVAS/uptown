// The engineer panel's content, as pure functions of what the worker sent:
// the "what's happening here" line, the metric rows (a plain-language
// label with the technical name beside it) and the sparklines' paths.
// Nothing here knows a scenario: every line follows from the snapshot,
// the node's settings and the wiring (CLAUDE.md principle 1).
import type { NodeMetrics, Snapshot } from "@uptown/sim";
import { ageText, isOverloaded, utilizationText } from "../scene/visuals";
import { theme as defaultTheme, type Theme } from "../scene/theme";
import type { DataCenterMap, HistorySample, NodeState } from "../worker-api";
import { money, ms, rate } from "./format";

/** How the line reads: all is well, something to watch, or a problem. */
export type Tone = "ok" | "warn" | "bad";

export interface Insight {
  readonly text: string;
  readonly tone: Tone;
}

/** Everything the panel knows about the rest of the system. */
export interface SystemView {
  readonly snapshot: Snapshot | null;
  readonly nodes: readonly NodeState[];
  readonly map: DataCenterMap;
}

/** What a kind of component is called in a sentence. */
const NOUNS: Readonly<Record<string, string>> = {
  server: "app servers",
  "load-balancer": "load balancer",
  cache: "cache",
  database: "database",
  cdn: "CDN",
  queue: "queue",
};

const noun = (kind: string | undefined) =>
  kind === undefined ? "next hop" : (NOUNS[kind] ?? kind);

/**
 * Where a node's sync calls spend their time: the downstream that holds
 * its threads the longest (carried rate × its response time), followed on
 * through any hop that itself mostly waits (a load balancer on its
 * servers, a cache-aside cache on the database behind its misses), so the
 * answer is the node where the time is spent. Null if it calls nothing.
 */
export function slowestDownstream(
  id: string,
  view: SystemView,
  t: Theme = defaultTheme,
): {
  readonly id: string;
  readonly kind: string;
  readonly responseMs: number;
} | null {
  const byId = new Map(view.snapshot?.nodes.map((n) => [n.nodeId, n]) ?? []);
  const kindOf = new Map(view.map.nodes.map((n) => [n.id, n.kind]));
  const stateOf = new Map(view.nodes.map((n) => [n.id, n]));
  const carried = new Map(
    view.snapshot?.edges.map((e) => [
      `${e.from}→${e.to}`,
      e.liveRate + e.abandonedRate,
    ]) ?? [],
  );
  const seen = new Set<string>([id]);
  let at = id;
  let best: string | null = null;
  for (;;) {
    let next: { id: string; score: number } | null = null;
    for (const e of view.map.edges) {
      if (e.from !== at || e.mode !== "sync" || seen.has(e.to)) continue;
      const m = byId.get(e.to);
      if (m === undefined) continue;
      const score = (carried.get(`${e.from}→${e.to}`) ?? 0) * m.responseMs;
      if (next === null || score > next.score) next = { id: e.to, score };
    }
    // Follow on only along calls that carry something.
    if (next === null || (best !== null && next.score <= 0)) break;
    best = next.id;
    const m = byId.get(next.id)!;
    // Does that hop spend most of its response waiting further down?
    const own = stateOf.get(next.id)?.aside
      ? m.effectiveServiceMs
      : m.responseMs - m.downstreamMs;
    if (m.responseMs <= 0 || 1 - own / m.responseMs < t.insight.waitingShare)
      break;
    seen.add(next.id);
    at = next.id;
  }
  if (best === null) return null;
  return {
    id: best,
    kind: kindOf.get(best) ?? "",
    responseMs: byId.get(best)!.responseMs,
  };
}

/** The "what's happening here" line for one node. */
export function nodeInsight(
  node: NodeState,
  m: NodeMetrics | undefined,
  view: SystemView,
  t: Theme = defaultTheme,
): Insight {
  const k = t.insight;
  if (m === undefined) return { text: "No data yet: press Play.", tone: "ok" };
  const failing = m.errorRate > k.minRate;
  const failClause = failing ? `, and ${rate(m.errorRate)} fail here` : "";

  if (m.down) {
    if (node.failOpen) {
      return {
        text: `Turned off: its callers skip it and go to the ${noun(firstSyncTarget(node.id, view))} directly.`,
        tone: "warn",
      };
    }
    if (node.broker) {
      return {
        text: "Turned off: new messages are refused; the backlog is kept.",
        tone: "bad",
      };
    }
    return {
      text:
        node.instances === 0
          ? "No instances running: every request sent here fails."
          : "Turned off: every request sent here fails.",
      tone: failing || m.arrivalRate > k.minRate ? "bad" : "warn",
    };
  }

  if (node.broker) {
    if (m.queueDepth >= 1 && m.oldestMessageAgeMs > k.behindMs) {
      return {
        text: `Messages are piling up: the consumers are ${ageText(m.oldestMessageAgeMs)} behind.`,
        tone: "warn",
      };
    }
    return m.arrivalRate > k.minRate
      ? { text: "Messages go straight on to the consumers.", tone: "ok" }
      : { text: "Quiet: no messages arriving.", tone: "ok" };
  }

  const busy = m.utilization >= k.busy;
  const waitShare =
    m.effectiveServiceMs > 0 ? m.downstreamMs / m.effectiveServiceMs : 0;
  const slow =
    waitShare >= k.waitingShare ? slowestDownstream(node.id, view, t) : null;

  if (busy && slow !== null) {
    return {
      text: `Threads are waiting on the ${noun(slow.kind)}: calls to ${slow.id} take ${ms(slow.responseMs)}${failClause}.`,
      tone: failing || isOverloaded(m.utilization) ? "bad" : "warn",
    };
  }
  if (busy && node.canIndex && !node.indexed) {
    return {
      text: `Busy with slow queries that scan whole tables: an index would make them cheap${failClause}.`,
      tone: failing || isOverloaded(m.utilization) ? "bad" : "warn",
    };
  }
  if (isOverloaded(m.utilization)) {
    return {
      text: `Overloaded: more arrives than it can serve, so the line grows${failClause}.`,
      tone: "bad",
    };
  }
  if (failing) {
    return {
      text: `${rate(m.errorRate)} fail here: turned away from a full line or timed out waiting.`,
      tone: "bad",
    };
  }
  if (m.wastedRate > k.minRate) {
    return {
      text: "Working on requests whose callers already gave up.",
      tone: "warn",
    };
  }
  if (busy) {
    return {
      text: `Busy (${utilizationText(m.utilization)}): close to full, so waits are growing.`,
      tone: "warn",
    };
  }
  if (node.hitRate !== null && m.servedRate > k.minRate) {
    const what = node.cachedTypes.includes("read") ? "reads" : "static files";
    return {
      text: `Answers ${Math.round(node.hitRate * 100)}% of ${what} itself; misses go on to the ${noun(firstSyncTarget(node.id, view))}.`,
      tone: "ok",
    };
  }
  if (m.downstreamErrorRate > k.minRate) {
    const where = worstDownstream(node.id, view);
    return {
      text: `${rate(m.downstreamErrorRate)} of its calls fail further down${where === null ? "" : `, at the ${noun(where)}`}.`,
      tone: "bad",
    };
  }
  if (m.arrivalRate <= k.minRate) {
    return { text: "Quiet: nothing is arriving.", tone: "ok" };
  }
  if (slow !== null) {
    return {
      text: `Healthy: most of each request is spent waiting on the ${noun(slow.kind)}.`,
      tone: "ok",
    };
  }
  return {
    text: `Healthy: plenty of room (${utilizationText(m.utilization)} busy).`,
    tone: "ok",
  };
}

/** The kind of the node below this one (along sync calls) where the most requests fail. */
function worstDownstream(id: string, view: SystemView): string | null {
  const errors = new Map(
    view.snapshot?.nodes.map((n) => [n.nodeId, n.errorRate]) ?? [],
  );
  const seen = new Set([id]);
  const todo = [id];
  let worst: { id: string; errorRate: number } | null = null;
  while (todo.length > 0) {
    const at = todo.pop()!;
    for (const e of view.map.edges) {
      if (e.from !== at || e.mode !== "sync" || seen.has(e.to)) continue;
      seen.add(e.to);
      todo.push(e.to);
      const r = errors.get(e.to) ?? 0;
      if (worst === null || r > worst.errorRate)
        worst = { id: e.to, errorRate: r };
    }
  }
  return worst === null
    ? null
    : (view.map.nodes.find((n) => n.id === worst.id)?.kind ?? null);
}

function firstSyncTarget(id: string, view: SystemView): string | undefined {
  const e = view.map.edges.find((e) => e.from === id && e.mode === "sync");
  return view.map.nodes.find((n) => n.id === e?.to)?.kind;
}

/** One line of the panel's metrics. */
export interface MetricRow {
  /** What it means, in plain words. */
  readonly label: string;
  /** Its technical name. */
  readonly tech: string;
  readonly value: string;
  readonly tone: Tone;
}

/** The node's live metrics, plain label first, technical name beside it. */
export function metricRows(
  node: NodeState,
  m: NodeMetrics | undefined,
  t: Theme = defaultTheme,
): MetricRow[] {
  if (m === undefined) return [];
  const k = t.insight;
  const row = (
    label: string,
    tech: string,
    value: string,
    tone: Tone = "ok",
  ): MetricRow => ({ label, tech, value, tone });
  const rows: MetricRow[] = [
    row(
      "How busy",
      "utilization",
      m.down ? "off" : utilizationText(m.utilization),
      isOverloaded(m.utilization)
        ? "bad"
        : m.utilization >= k.busy
          ? "warn"
          : "ok",
    ),
    row("Arriving", "arrival rate λ", rate(m.arrivalRate)),
    row("Handled", "served rate", rate(m.servedRate)),
    row(
      "Failing here",
      "error rate",
      rate(m.errorRate),
      m.errorRate > k.minRate ? "bad" : "ok",
    ),
  ];
  if (node.broker) {
    rows.push(
      row("Messages waiting", "backlog", count(m.queueDepth)),
      row(
        "Oldest message",
        "age of oldest message",
        m.queueDepth >= 0.5 ? ageText(m.oldestMessageAgeMs) : "—",
        m.oldestMessageAgeMs > k.behindMs ? "warn" : "ok",
      ),
    );
  } else {
    rows.push(
      row(
        "Waiting in line",
        "queue depth",
        count(m.queueDepth),
        m.queueDepth >= 1 ? "warn" : "ok",
      ),
    );
  }
  if (node.aside) {
    // A cache-aside cache: its own lookup apart from what its callers wait
    // for in all, misses through the database included.
    rows.push(
      row("Own lookup", "lookup time p50", ms(m.p50Ms)),
      row("Response with misses", "response time R", ms(m.responseMs)),
    );
  } else {
    rows.push(
      row("Typical response", "latency p50", ms(m.p50Ms)),
      row("Slowest responses", "latency p99", ms(m.p99Ms)),
    );
  }
  if (node.hitRate !== null) {
    rows.push(row("Answered here", "hits", rate(m.completedRate)));
  }
  if (m.downstreamMs > 0 || m.inCall > 0.01) {
    rows.push(
      row("Waiting on calls", "downstream time D", ms(m.downstreamMs)),
      row(
        "Threads held in calls",
        node.kind === "load-balancer"
          ? "connections in call"
          : "in-call threads",
        count(m.inCall),
      ),
    );
  }
  if (m.downstreamErrorRate > k.minRate) {
    rows.push(
      row(
        "Failing further down",
        "downstream errors",
        rate(m.downstreamErrorRate),
        "bad",
      ),
    );
  }
  if (m.wastedRate > k.minRate) {
    rows.push(
      row(
        "Work nobody waits for",
        "abandoned requests",
        rate(m.wastedRate),
        "warn",
      ),
    );
  }
  rows.push(row("Running cost", "cost per hour", `${money(m.costPerHour)}/h`));
  return rows;
}

const count = (x: number) =>
  x < 10 ? x.toFixed(1) : Math.round(x).toLocaleString("en-US");

/** A node's sparkline series over the history, oldest first. */
export interface SparkSeries {
  readonly utilization: readonly number[];
  readonly p99Ms: readonly (number | null)[];
  readonly errorRate: readonly number[];
}

export function sparkSeries(
  history: readonly HistorySample[],
  id: string,
): SparkSeries {
  const samples = history.map((h) => h.nodes[id]);
  return {
    utilization: samples.map((s) => s?.utilization ?? 0),
    p99Ms: samples.map((s) => s?.p99Ms ?? null),
    errorRate: samples.map((s) => s?.errorRate ?? 0),
  };
}

/**
 * An SVG path through the values, left to right over `slots` places (the
 * newest at the right edge), scaled so `max` touches the top. A null
 * breaks the line (no data that second). Values above max are clamped.
 */
export function sparkPath(
  values: readonly (number | null)[],
  slots: number,
  width: number,
  height: number,
  max: number,
): string {
  if (values.length === 0 || !(max > 0)) return "";
  const step = slots > 1 ? width / (slots - 1) : 0;
  const offset = slots - values.length;
  let d = "";
  let pen = false;
  values.forEach((v, i) => {
    if (v === null) {
      pen = false;
      return;
    }
    const x = (offset + i) * step;
    const y = height - (Math.min(Math.max(v, 0), max) / max) * height;
    d += `${pen ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`;
    pen = true;
  });
  return d;
}

/** The top of a sparkline's scale: the series' largest value, at least `floor`. */
export function sparkMax(
  values: readonly (number | null)[],
  floor: number,
): number {
  let max = floor;
  for (const v of values) if (v !== null && v > max) max = v;
  return max;
}
