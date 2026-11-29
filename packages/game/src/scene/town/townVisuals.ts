// Snapshot → town parameters: how many citizens set out, how big the crowd
// outside each service's building is, how many of them wait with a
// "loading" bubble, whether a citizen leaves happy or under a storm cloud,
// and how warm the data center's windows glow. Pure functions of the
// (interpolated) snapshot and the theme, tested without a renderer. The
// town's components only apply what these return (CLAUDE.md principle 1).
//
// Per service: a service is one entry node of the scenario (where a
// client's traffic arrives), so the mappings work unchanged when the town
// has several services, each with its own building.
import type { NodeMetrics, Snapshot } from "@uptown/sim";
import { heatColor, isOverloaded, type Rgb } from "../visuals";
import {
  townTheme as defaultTheme,
  type Quality,
  type TownTheme,
} from "./townTheme";

const clamp = (v: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, v));

/** 0 below a, 1 above b, a smooth S between. */
export function smoothstep(a: number, b: number, x: number): number {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

/** One service's numbers this frame, read from its entry node. */
export interface ServiceStats {
  /** Requests arriving at the service, req/s. */
  readonly arrivalRate: number;
  /** Mean time a request spends in the service, ms (the entry's R). */
  readonly meanMs: number;
  /** Median and 99th percentile latency, ms; null when nothing succeeded. */
  readonly p50Ms: number | null;
  readonly p99Ms: number | null;
  /** Share of its requests failing, here or further down, 0–1. */
  readonly errorShare: number;
}

const NO_SERVICE: ServiceStats = {
  arrivalRate: 0,
  meanMs: 0,
  p50Ms: null,
  p99Ms: null,
  errorShare: 0,
};

/**
 * A service's numbers from the snapshot. Its arrival rate, mean response
 * (R: the mean time a call to the entry node holds its caller, every hop
 * below included) and failures (at the entry, plus its calls failing
 * further down) come from its entry node. Its percentiles too, except when
 * it is the town's only service: the system's end-to-end p50/p99 then
 * describe exactly its requests, and they see the tails of every hop,
 * where the entry node's own percentiles count the hops below by their
 * mean.
 */
export function serviceStats(
  snapshot: Snapshot | null,
  entry: string,
  onlyService: boolean,
): ServiceStats {
  const m: NodeMetrics | undefined = snapshot?.nodes.find(
    (n) => n.nodeId === entry,
  );
  if (snapshot === null || m === undefined) return NO_SERVICE;
  const failing = m.errorRate + m.downstreamErrorRate;
  return {
    arrivalRate: m.arrivalRate,
    meanMs: m.responseMs,
    p50Ms: onlyService ? snapshot.totals.p50Ms : m.p50Ms,
    p99Ms: onlyService ? snapshot.totals.p99Ms : m.p99Ms,
    errorShare: m.arrivalRate > 0 ? clamp(failing / m.arrivalRate, 0, 1) : 0,
  };
}

/**
 * Citizens waiting on a service right now, by Little's law: L = λ × W,
 * the arrival rate times the mean time each spends in it.
 */
export function waitingCitizens(s: ServiceStats): number {
  return Math.max(0, s.arrivalRate) * (Math.max(0, s.meanMs) / 1000);
}

/**
 * Waiting citizens → how many stand outside the service's building
 * (continuous, so figures grow in instead of popping). The first
 * `crowd.inside` are in the shop being served and do not show; the rest
 * are log-scaled and capped by quality.
 */
export function crowdSize(
  waiting: number,
  quality: Quality = "high",
  t: TownTheme = defaultTheme,
): number {
  const outside = waiting - t.crowd.inside;
  if (!(outside > 0)) return 0;
  return Math.min(
    t.crowd.max[quality],
    Math.log2(1 + outside) * t.crowd.perDoubling,
  );
}

/**
 * Offered req/s → citizens setting out from their houses per wall second:
 * a visual sample of the traffic, log-scaled and capped (fewer at low
 * quality). Busier lunchtimes mean more people in the street.
 */
export function walkerRate(
  offeredRps: number,
  quality: Quality = "high",
  t: TownTheme = defaultTheme,
): number {
  if (!(offeredRps > 0)) return 0;
  const w = t.walkers;
  const rate = Math.min(
    w.maxPerSecond,
    Math.log2(1 + offeredRps) * w.perDoubling,
  );
  return quality === "low" ? rate * w.lowQualityShare : rate;
}

/**
 * Latency → the share of the waiting crowd showing a "loading" bubble,
 * 0 to `loading.maxShare` (about a quarter: enough to say "slow", few
 * enough that the crowd still reads as people). The median sets most of
 * it; a slow tail on its own (p99) shows up to half of that. No data
 * (nothing succeeds) shows none: those citizens are leaving under storm
 * clouds instead.
 */
export function loadingShare(
  p50Ms: number | null,
  p99Ms: number | null,
  t: TownTheme = defaultTheme,
): number {
  const { okMs, slowMs } = t.loading;
  const fromP50 = p50Ms === null ? 0 : smoothstep(okMs, slowMs, p50Ms);
  const fromP99 =
    p99Ms === null ? 0 : 0.5 * smoothstep(okMs * 2, slowMs * 2, p99Ms);
  return t.loading.maxShare * Math.max(fromP50, fromP99);
}

/** How a citizen's visit ends. */
export type Outcome = "error" | "success";

/**
 * A citizen's visit, from the service's error share and the citizen's own
 * draw u in [0, 1): a share errorShare of citizens fail. Over many
 * citizens the town shows the same share as the snapshot.
 */
export function visitOutcome(errorShare: number, u: number): Outcome {
  return u < errorShare ? "error" : "success";
}

/** What floats over a citizen leaving happy: a heart when fast, a check when slow. */
export function successIcon(
  p99Ms: number | null,
  t: TownTheme = defaultTheme,
): "heart" | "check" {
  return p99Ms !== null && p99Ms < t.outcomes.heartUnderMs ? "heart" : "check";
}

/** How the data center building looks this frame. */
export interface DataCenterLook {
  /** The busiest node's utilization, clamped to 0–1. */
  readonly warmth: number;
  /** Window light colour (the data center view's heat ramp) and intensity. */
  readonly windowColor: Rgb;
  readonly windowIntensity: number;
  /** Some node inside is past 100%. */
  readonly overloaded: boolean;
  /** The red roof light's brightness, 0 (off) to 1; it pulses while overloaded. */
  readonly roofLight: number;
}

/**
 * The building's windows glow with its busiest node's heat (the same ramp
 * as the blocks inside), and a red roof light pulses while any node inside
 * is overloaded. With reduced motion the light holds steady instead.
 */
export function dataCenterLook(
  snapshot: Snapshot | null,
  timeMs: number,
  reducedMotion = false,
  t: TownTheme = defaultTheme,
): DataCenterLook {
  const d = t.dataCenter;
  const up = snapshot?.nodes.filter((n) => !n.down) ?? [];
  const busiest = up.reduce((u, n) => Math.max(u, n.utilization), 0);
  const warmth = clamp(busiest, 0, 1);
  const overloaded = up.some((n) => isOverloaded(n.utilization));
  const pulse = reducedMotion
    ? 1
    : 0.625 + 0.375 * Math.cos((2 * Math.PI * timeMs) / d.roofPulseMs);
  return {
    warmth,
    windowColor: heatColor(warmth),
    windowIntensity: d.windowIdle + (d.windowFull - d.windowIdle) * warmth,
    overloaded,
    roofLight: overloaded ? pulse : 0,
  };
}

/** Everything the town draws for one service this frame. */
export interface ServiceLook {
  readonly stats: ServiceStats;
  readonly waiting: number;
  readonly crowd: number;
  readonly walkersPerSecond: number;
  readonly loading: number;
  readonly icon: "heart" | "check";
}

/** One service's look: the mappings above together. */
export function serviceLook(
  snapshot: Snapshot | null,
  entry: string,
  onlyService: boolean,
  quality: Quality = "high",
  t: TownTheme = defaultTheme,
): ServiceLook {
  const stats = serviceStats(snapshot, entry, onlyService);
  const waiting = waitingCitizens(stats);
  return {
    stats,
    waiting,
    crowd: crowdSize(waiting, quality, t),
    walkersPerSecond: walkerRate(stats.arrivalRate, quality, t),
    loading: loadingShare(stats.p50Ms, stats.p99Ms, t),
    icon: successIcon(stats.p99Ms, t),
  };
}
