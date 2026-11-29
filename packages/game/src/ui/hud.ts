// The system HUD's numbers: what it shows from the totals, and how a shown
// number rolls towards a new one. Pure, tested without a renderer.
import type { SystemTotals } from "@uptown/sim";

/** What the HUD shows; null is "—" (no data). */
export interface HudValues {
  /** Share of finished requests that succeeded, 0–1; null when none finished. */
  readonly successRate: number | null;
  readonly p50Ms: number | null;
  readonly p99Ms: number | null;
  readonly costPerMonth: number | null;
}

export function hudValues(totals: SystemTotals | undefined): HudValues {
  if (totals === undefined) {
    return { successRate: null, p50Ms: null, p99Ms: null, costPerMonth: null };
  }
  const finished = totals.throughput + totals.errorRate;
  return {
    successRate: finished > 0 ? 1 - totals.errorFraction : null,
    p50Ms: totals.p50Ms,
    p99Ms: totals.p99Ms,
    costPerMonth: totals.costPerMonth,
  };
}

/**
 * One step of a rolling number: eases `shown` towards `target` with time
 * constant `tauMs` over `dtMs`, landing on it once within `snap`. A null
 * on either side lands at once: "—" never rolls, and a number appearing
 * starts where it is.
 */
export function roll(
  shown: number | null,
  target: number | null,
  dtMs: number,
  tauMs: number,
  snap: number,
): number | null {
  if (shown === null || target === null) return target;
  const next = target + (shown - target) * Math.exp(-dtMs / tauMs);
  return Math.abs(next - target) < snap ? target : next;
}

export const hudFormat = {
  successRate: (x: number | null) =>
    x === null
      ? "—"
      : // Never round a failing system up to 100%.
        `${(Math.floor(x * 1000) / 10).toFixed(1)}%`,
  latency: (x: number | null) =>
    x === null
      ? "—"
      : x < 1000
        ? `${Math.round(x)} ms`
        : `${(x / 1000).toFixed(x < 10_000 ? 2 : 1)} s`,
  money: (x: number | null) =>
    x === null ? "—" : `$${Math.round(x).toLocaleString("en-US")}`,
};

/** How close a rolling value must get to land, per HUD value. */
export const hudSnap: Record<keyof HudValues, number> = {
  successRate: 0.0005,
  p50Ms: 0.5,
  p99Ms: 0.5,
  costPerMonth: 0.5,
};
