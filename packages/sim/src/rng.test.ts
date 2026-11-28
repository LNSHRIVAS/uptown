import { describe, expect, it } from "vitest";
import { createRng, nextFloat, nextUint32, type RngState } from "./rng";

function floats(state: RngState, count: number): number[] {
  const out: number[] = [];
  let s = state;
  for (let i = 0; i < count; i++) {
    const r = nextFloat(s);
    out.push(r.value);
    s = r.state;
  }
  return out;
}

describe("seeded RNG (mulberry32)", () => {
  it("produces the same sequence for the same seed", () => {
    expect(floats(createRng(42), 1000)).toEqual(floats(createRng(42), 1000));
  });

  it("produces different sequences for different seeds", () => {
    expect(floats(createRng(1), 20)).not.toEqual(floats(createRng(2), 20));
  });

  it("matches the reference mulberry32 output, so the sequence never drifts", () => {
    // Golden values from the reference implementation (Tommy Ettinger's
    // mulberry32, as popularised by bryc/code PRNGs.md) for seed 1.
    let s = createRng(1);
    const values: number[] = [];
    for (let i = 0; i < 3; i++) {
      const r = nextUint32(s);
      values.push(r.value);
      s = r.state;
    }
    expect(values).toEqual([2693262067, 11749833, 2265367787]);
  });

  it("is pure: drawing does not change the input state", () => {
    const s = createRng(7);
    const a = nextFloat(s);
    const b = nextFloat(s);
    expect(a).toEqual(b);
    expect(a.state).not.toEqual(s);
  });

  it("can be resumed from a saved state", () => {
    const s0 = createRng(99);
    const all = floats(s0, 10);
    let s = s0;
    for (let i = 0; i < 5; i++) s = nextFloat(s).state;
    expect(floats(s, 5)).toEqual(all.slice(5));
  });

  it("returns floats in [0, 1) that are roughly uniform", () => {
    const xs = floats(createRng(123), 20000);
    expect(xs.every((x) => x >= 0 && x < 1)).toBe(true);
    const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
    expect(mean).toBeGreaterThan(0.49);
    expect(mean).toBeLessThan(0.51);
    // Each decile should hold about 10% of the draws.
    const buckets = new Array<number>(10).fill(0);
    for (const x of xs) buckets[Math.floor(x * 10)]! += 1;
    for (const count of buckets) {
      expect(count / xs.length).toBeGreaterThan(0.09);
      expect(count / xs.length).toBeLessThan(0.11);
    }
  });

  it("accepts any number as a seed by reducing it to 32 bits", () => {
    expect(floats(createRng(2 ** 32 + 5), 5)).toEqual(floats(createRng(5), 5));
    expect(() => createRng(Number.NaN)).toThrow(/seed/);
  });
});
