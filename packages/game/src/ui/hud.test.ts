import type { SystemTotals } from "@uptown/sim";
import { describe, expect, it } from "vitest";
import { hudFormat, hudValues, roll } from "./hud";

const totals = (over: Partial<SystemTotals>): SystemTotals => ({
  offeredRate: 35,
  throughput: 25.3,
  errorRate: 9.7,
  errorFraction: 9.7 / 35,
  p50Ms: 20_622,
  p99Ms: 21_425,
  costPerHour: 0.3365,
  costPerMonth: 245.65,
  jobs: {
    enqueuedRate: 0,
    completedRate: 0,
    errorRate: 0,
    inSystem: 0,
    oldestMessageAgeMs: 0,
  },
  ...over,
});

describe("HUD values", () => {
  it("shows the success rate, latencies and monthly cost", () => {
    const v = hudValues(totals({}));
    expect(v.successRate).toBeCloseTo(25.3 / 35);
    expect(v.p99Ms).toBe(21_425);
    expect(v.costPerMonth).toBe(245.65);
  });

  it('shows "—" when nothing finished or no request succeeded', () => {
    const v = hudValues(
      totals({
        throughput: 0,
        errorRate: 0,
        errorFraction: 0,
        p50Ms: null,
        p99Ms: null,
      }),
    );
    expect(v.successRate).toBeNull();
    expect(hudFormat.successRate(v.successRate)).toBe("—");
    expect(hudFormat.latency(v.p99Ms)).toBe("—");
    expect(hudFormat.money(hudValues(undefined).costPerMonth)).toBe("—");
  });

  it("never rounds a failing system up to 100%", () => {
    expect(hudFormat.successRate(0.99999)).toBe("99.9%");
    expect(hudFormat.successRate(1)).toBe("100.0%");
    expect(hudFormat.latency(205)).toBe("205 ms");
    expect(hudFormat.latency(21_425)).toBe("21.4 s");
    expect(hudFormat.money(245.65)).toBe("$246");
  });
});

describe("rolling numbers", () => {
  it("eases towards the target and lands on it", () => {
    let shown: number | null = 100;
    const seen: number[] = [];
    for (let i = 0; i < 120; i++) {
      shown = roll(shown, 300, 1000 / 60, 220, 0.5);
      seen.push(shown!);
    }
    for (let i = 1; i < seen.length; i++)
      expect(seen[i]!).toBeGreaterThanOrEqual(seen[i - 1]!);
    // Smooth: no frame jumps more than a tenth of the way.
    expect(seen[0]! - 100).toBeLessThan(0.1 * 200);
    expect(seen.at(-1)).toBe(300);
  });

  it("jumps to and from no data instead of rolling", () => {
    expect(roll(120, null, 16, 220, 0.5)).toBeNull();
    expect(roll(null, 120, 16, 220, 0.5)).toBe(120);
  });
});
