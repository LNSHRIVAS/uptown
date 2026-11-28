import { describe, expect, it } from "vitest";
import {
  latencyPercentileMs,
  sakasegawaWaitMs,
  serveQueue,
  type QueueInput,
} from "./queue";

// Test fixtures, not defaults: real component numbers live in @uptown/content.
const S = 20; // ms
const base: QueueInput = {
  arrivalRate: 0,
  instances: 1,
  throughputPerInstance: 50, // = 1 / S, so one instance is one M/M/1 server
  serviceTimeMs: S,
  queueCapacity: 100,
  timeoutMs: 1_000,
  dtSeconds: 0.1,
  backlog: 0,
};

function at(utilization: number, overrides: Partial<QueueInput> = {}) {
  const input = { ...base, ...overrides };
  const capacity = input.instances * input.throughputPerInstance;
  return serveQueue({ ...input, arrivalRate: utilization * capacity });
}

describe("Sakasegawa M/M/c waiting time", () => {
  it("is exact M/M/1 for one instance: Wq = S × ρ / (1 − ρ)", () => {
    for (const rho of [0.1, 0.5, 0.9]) {
      expect(sakasegawaWaitMs(rho, 1, S)).toBeCloseTo((S * rho) / (1 - rho));
    }
  });

  it("is zero with no load and grows without bound as ρ → 1", () => {
    expect(sakasegawaWaitMs(0, 1, S)).toBe(0);
    expect(sakasegawaWaitMs(0.99, 1, S)).toBeGreaterThan(90 * S);
    expect(sakasegawaWaitMs(0.999, 1, S)).toBeGreaterThan(
      sakasegawaWaitMs(0.99, 1, S) * 5,
    );
  });

  it("waits less with more servers at the same utilization", () => {
    const one = sakasegawaWaitMs(0.8, 1, S);
    const four = sakasegawaWaitMs(0.8, 4, S);
    const sixteen = sakasegawaWaitMs(0.8, 16, S);
    expect(four).toBeLessThan(one);
    expect(sixteen).toBeLessThan(four);
  });
});

describe("latency percentiles", () => {
  it("applies the exponential tail to queueing delay only: pX = S + Wq × ln(1 / (1 − q))", () => {
    const timeout = 10_000;
    expect(latencyPercentileMs(S, 100, 0.5, timeout)).toBeCloseTo(
      S + 100 * Math.LN2,
    );
    expect(latencyPercentileMs(S, 100, 0.99, timeout)).toBeCloseTo(
      S + 100 * Math.log(100),
    );
  });

  it("an idle node reports p50 ≈ p99 ≈ S", () => {
    const idle = serveQueue(base);
    expect(idle.p50Ms).toBeCloseTo(S);
    expect(idle.p99Ms).toBeCloseTo(S);
    const light = at(0.01);
    expect(light.p99Ms).toBeGreaterThan(S);
    expect(light.p99Ms).toBeLessThan(S * 1.1);
  });

  it("never reports a successful request waiting longer than the timeout", () => {
    expect(latencyPercentileMs(S, 1e9, 0.99, 500)).toBeCloseTo(S + 500);
  });
});

describe("below saturation", () => {
  it("latency at 90% utilization is about 9× worse than at 10% (single instance)", () => {
    // Sakasegawa with c = 1: W ≈ 10·S at ρ = 0.9 and ≈ 1.11·S at ρ = 0.1.
    const low = at(0.1);
    const high = at(0.9);
    expect(low.responseMs).toBeCloseTo(S / 0.9);
    expect(high.responseMs).toBeCloseTo(10 * S);
    const ratio = high.responseMs / low.responseMs;
    expect(ratio).toBeGreaterThan(8);
    expect(ratio).toBeLessThan(10);
  });

  it("latency rises sharply past 90% utilization", () => {
    const w = (rho: number) => at(rho).responseMs;
    // From 50% to 90% roughly quintuples W; the last 8 points multiply it again.
    expect(w(0.98) / w(0.9)).toBeGreaterThan(4);
    expect(w(0.9) - w(0.5)).toBeGreaterThan(w(0.5) - w(0.1));
  });

  it("doubling instances at the same load lowers utilization and latency", () => {
    const load = 0.8 * base.throughputPerInstance;
    const one = serveQueue({ ...base, arrivalRate: load, instances: 1 });
    const two = serveQueue({ ...base, arrivalRate: load, instances: 2 });
    expect(two.utilization).toBeCloseTo(one.utilization / 2);
    expect(two.responseMs).toBeLessThan(one.responseMs);
    expect(two.p99Ms).toBeLessThan(one.p99Ms);
  });

  it("serves everything, keeps no backlog and reports Little's-law queue depth", () => {
    const r = at(0.5);
    expect(r.servedRate).toBeCloseTo(25);
    expect(r.errorRate).toBeCloseTo(0);
    expect(r.backlog).toBe(0);
    // Lq = λ × Wq = 25 req/s × 20 ms = 0.5 requests.
    expect(r.queueDepth).toBeCloseTo(0.5);
  });

  it("times out the tail of requests whose wait exceeds the timeout", () => {
    // ρ = 0.99: Wq = 99 × 20 ms ≈ 2 s, so a 1 s timeout loses e^(−1/1.98) ≈ 60%.
    const r = at(0.99);
    const timedOutShare = Math.exp(-base.timeoutMs / r.waitMs);
    expect(r.timedOutRate).toBeCloseTo(r.arrivalRate * timedOutShare);
    expect(r.errorRate).toBeCloseTo(r.timedOutRate);
    expect(r.servedRate + r.errorRate).toBeCloseTo(r.arrivalRate);
    // With a generous timeout almost nothing times out at the same load.
    expect(at(0.9, { timeoutMs: 60_000 }).errorRate).toBeLessThan(1e-6);
  });
});

describe("at and above saturation", () => {
  it("grows the backlog by (λ − capacity) × dt and serves at capacity", () => {
    const r = serveQueue({ ...base, arrivalRate: 70 }); // capacity 50 req/s
    expect(r.utilization).toBeCloseTo(1.4);
    expect(r.servedRate).toBeCloseTo(50);
    expect(r.backlog).toBeCloseTo(2); // (70 − 50) × 0.1 s
    expect(r.queueDepth).toBeCloseTo(2);
    expect(r.errorRate).toBe(0);
    // Waiting time is backlog / capacity: 2 / 50 req/s = 40 ms.
    expect(r.waitMs).toBeCloseTo(40);
  });

  it("drops what does not fit in a bounded queue", () => {
    // A long timeout, so the queue bound and not the timeout is what bites.
    const r = serveQueue({
      ...base,
      arrivalRate: 70,
      backlog: 99.5,
      timeoutMs: 10_000,
    });
    expect(r.backlog).toBe(base.queueCapacity);
    expect(r.droppedRate).toBeCloseTo((99.5 + 7 - 5 - 100) / 0.1);
    expect(r.servedRate).toBeCloseTo(50);
  });

  it("times out queued requests that could not be served before the timeout", () => {
    // 50 req/s × 1 s timeout: at most 50 queued requests can still make it.
    const r = serveQueue({ ...base, arrivalRate: 70, backlog: 60 });
    expect(r.backlog).toBeCloseTo(50);
    expect(r.droppedRate).toBe(0);
    expect(r.timedOutRate).toBeCloseTo((60 + 7 - 5 - 50) / 0.1);
    expect(r.p99Ms).toBeLessThanOrEqual(S + base.timeoutMs + 1e-9);
  });

  it("drains a backlog at full capacity once load falls", () => {
    // 8 queued + 1 arriving, 5 served per 100 ms tick.
    const r = serveQueue({ ...base, arrivalRate: 10, backlog: 8 });
    expect(r.servedRate).toBeCloseTo(50);
    expect(r.backlog).toBeCloseTo(4);
    const empty = serveQueue({ ...base, arrivalRate: 10, backlog: 4 });
    expect(empty.backlog).toBeCloseTo(0);
    expect(empty.servedRate).toBeCloseTo(50);
    // The drained queue then behaves like any lightly loaded node.
    const after = serveQueue({ ...base, arrivalRate: 10, backlog: 0 });
    expect(after.servedRate).toBeCloseTo(10);
  });

  it("conserves requests: backlog + arrivals = served + dropped + timed out + new backlog", () => {
    const input = { ...base, arrivalRate: 400, backlog: 80 };
    const r = serveQueue(input);
    const dt = input.dtSeconds;
    expect(
      (r.servedRate + r.droppedRate + r.timedOutRate) * dt + r.backlog,
    ).toBeCloseTo(input.backlog + input.arrivalRate * dt);
  });

  it("with no queue at all, everything above capacity fails at once", () => {
    const r = serveQueue({ ...base, arrivalRate: 80, queueCapacity: 0 });
    expect(r.servedRate).toBeCloseTo(50);
    expect(r.errorRate).toBeCloseTo(30);
    expect(r.backlog).toBe(0);
  });
});
