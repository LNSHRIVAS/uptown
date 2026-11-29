// Smooth motion between snapshots: the worker posts a frame per wake
// (about 10 Hz at 1×), the page renders at 60 fps. Each render shows the
// last two snapshots blended by how far wall time has got from the older
// one's arrival to the newer one's: one frame interval behind real time,
// so nothing jumps. Pure functions, tested without a renderer.
import type { EdgeMetrics, NodeMetrics, Snapshot } from "@uptown/sim";
import { theme as defaultTheme, type Theme } from "./theme";

/**
 * How far to blend from the previous snapshot (0) to the latest (1) at
 * wall time `now`, given when each arrived (ms). The newest shows as it is
 * when there is no previous one, or the gap is longer than the theme's
 * maxInterpolationMs (a pause, a single step).
 */
export function blendFactor(
  now: number,
  previousAt: number | null,
  latestAt: number,
  t: Theme = defaultTheme,
): number {
  if (previousAt === null) return 1;
  const interval = latestAt - previousAt;
  if (!(interval > 0) || interval > t.timings.maxInterpolationMs) return 1;
  return Math.min(1, Math.max(0, (now - latestAt) / interval));
}

const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
/** A latency: null (no data) on either side shows the newer one as it is. */
const lerpNullable = (a: number | null, b: number | null, k: number) =>
  a === null || b === null ? b : lerp(a, b, k);

function blendNode(a: NodeMetrics, b: NodeMetrics, k: number): NodeMetrics {
  return {
    ...b,
    arrivalRate: lerp(a.arrivalRate, b.arrivalRate, k),
    servedRate: lerp(a.servedRate, b.servedRate, k),
    completedRate: lerp(a.completedRate, b.completedRate, k),
    errorRate: lerp(a.errorRate, b.errorRate, k),
    jobErrorRate: lerp(a.jobErrorRate, b.jobErrorRate, k),
    jobCompletedRate: lerp(a.jobCompletedRate, b.jobCompletedRate, k),
    enqueuedRate: lerp(a.enqueuedRate, b.enqueuedRate, k),
    oldestMessageAgeMs: lerp(a.oldestMessageAgeMs, b.oldestMessageAgeMs, k),
    wastedRate: lerp(a.wastedRate, b.wastedRate, k),
    downstreamErrorRate: lerp(a.downstreamErrorRate, b.downstreamErrorRate, k),
    utilization: lerp(a.utilization, b.utilization, k),
    queueDepth: lerp(a.queueDepth, b.queueDepth, k),
    p50Ms: lerpNullable(a.p50Ms, b.p50Ms, k),
    p99Ms: lerpNullable(a.p99Ms, b.p99Ms, k),
    costPerHour: lerp(a.costPerHour, b.costPerHour, k),
    downstreamMs: lerp(a.downstreamMs, b.downstreamMs, k),
    effectiveServiceMs: lerp(a.effectiveServiceMs, b.effectiveServiceMs, k),
    responseMs: lerp(a.responseMs, b.responseMs, k),
    inCall: lerp(a.inCall, b.inCall, k),
  };
}

function blendEdge(a: EdgeMetrics, b: EdgeMetrics, k: number): EdgeMetrics {
  return {
    ...b,
    liveRate: lerp(a.liveRate, b.liveRate, k),
    jobRate: lerp(a.jobRate, b.jobRate, k),
    abandonedRate: lerp(a.abandonedRate, b.abandonedRate, k),
  };
}

/**
 * The snapshot `k` of the way from `a` to `b`: every rate, level and
 * latency blended; flags (down) and the tick from `b`. A node or edge
 * missing from `a`, or an `a` that does not come before `b` (a new
 * scenario, a restart), shows `b` as it is.
 */
export function blendSnapshots(
  a: Snapshot | null,
  b: Snapshot,
  k: number,
): Snapshot {
  if (a === null || k >= 1 || a.tick >= b.tick) return b;
  const before = new Map(a.nodes.map((n) => [n.nodeId, n]));
  const ta = a.totals;
  const tb = b.totals;
  return {
    tick: b.tick,
    timeSeconds: lerp(a.timeSeconds, b.timeSeconds, k),
    nodes: b.nodes.map((n) => {
      const m = before.get(n.nodeId);
      return m === undefined ? n : blendNode(m, n, k);
    }),
    edges: b.edges.map((e, i) => {
      const m = a.edges[i];
      return m === undefined || m.from !== e.from || m.to !== e.to
        ? e
        : blendEdge(m, e, k);
    }),
    totals: {
      ...tb,
      offeredRate: lerp(ta.offeredRate, tb.offeredRate, k),
      throughput: lerp(ta.throughput, tb.throughput, k),
      errorRate: lerp(ta.errorRate, tb.errorRate, k),
      errorFraction: lerp(ta.errorFraction, tb.errorFraction, k),
      p50Ms: lerpNullable(ta.p50Ms, tb.p50Ms, k),
      p99Ms: lerpNullable(ta.p99Ms, tb.p99Ms, k),
      costPerHour: lerp(ta.costPerHour, tb.costPerHour, k),
      costPerMonth: lerp(ta.costPerMonth, tb.costPerMonth, k),
    },
  };
}
