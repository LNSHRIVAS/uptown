import { describe, expect, it } from "vitest";
import {
  latencyPercentileMs,
  sakasegawaWaitMs,
  serveQueue,
  steadyQueueLength,
  utilizationForQueueLength,
  type QueueInput,
  type QueueResult,
} from "./queue";

// Test fixtures, not defaults: real component numbers live in @uptown/content.
const S = 20; // ms
const base: QueueInput = {
  arrivalRate: 0,
  servers: 1, // capacity = 1 × 1000 / 20 ms = 50 req/s
  serviceTimeMs: S,
  queueCapacity: 100,
  timeoutMs: 1_000,
  dtSeconds: 0.1,
  inSystem: 0,
};

function capacityOf(input: QueueInput): number {
  return (input.servers * 1_000) / input.serviceTimeMs;
}

/** Runs the same load for `ticks` ticks, carrying the queue, and returns every tick. */
function simulate(
  input: QueueInput,
  ticks: number,
  utilization?: number,
): QueueResult[] {
  const arrivalRate =
    utilization === undefined
      ? input.arrivalRate
      : utilization * capacityOf(input);
  const out: QueueResult[] = [];
  let inSystem = input.inSystem;
  for (let i = 0; i < ticks; i++) {
    const r = serveQueue({ ...input, arrivalRate, inSystem });
    out.push(r);
    inSystem = r.inSystem;
  }
  return out;
}

/** The result after a long run at a fixed utilization: the steady state. */
function settled(utilization: number, overrides: Partial<QueueInput> = {}) {
  return simulate({ ...base, ...overrides }, 3_000, utilization).at(-1)!;
}

function relativeDiff(a: number, b: number): number {
  return Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), 1e-9);
}

describe("Sakasegawa M/M/c waiting time", () => {
  it("is exact M/M/1 for one server: Wq = S × ρ / (1 − ρ)", () => {
    for (const rho of [0.1, 0.5, 0.9]) {
      expect(sakasegawaWaitMs(rho, 1, S)).toBeCloseTo((S * rho) / (1 - rho));
    }
  });

  it("gives Wq ≈ 550 ms for one 3-thread Puma instance at ρ = 0.9 (c = 3, S = 200 ms)", () => {
    expect(sakasegawaWaitMs(0.9, 3, 200)).toBeCloseTo(550, 0);
  });

  it("waits less with more servers at the same utilization", () => {
    const one = sakasegawaWaitMs(0.8, 1, S);
    const four = sakasegawaWaitMs(0.8, 4, S);
    expect(four).toBeLessThan(one);
    expect(sakasegawaWaitMs(0.8, 16, S)).toBeLessThan(four);
  });

  it("is zero with no load and unbounded at saturation", () => {
    expect(sakasegawaWaitMs(0, 1, S)).toBe(0);
    expect(sakasegawaWaitMs(1, 1, S)).toBe(Number.POSITIVE_INFINITY);
  });
});

describe("steady-state queue length", () => {
  it("obeys Little's law: Lq = λ × Wq", () => {
    for (const c of [1, 3, 8]) {
      for (const rho of [0.2, 0.7, 0.95]) {
        const lambda = (rho * c * 1_000) / S;
        expect(steadyQueueLength(rho, c)).toBeCloseTo(
          (lambda * sakasegawaWaitMs(rho, c, S)) / 1_000,
        );
      }
    }
  });

  it("can be inverted to the utilization that sustains a queue length", () => {
    for (const c of [1, 3]) {
      for (const rho of [0.05, 0.5, 0.99]) {
        expect(
          utilizationForQueueLength(steadyQueueLength(rho, c), c),
        ).toBeCloseTo(rho, 9);
      }
    }
  });
});

describe("latency percentiles", () => {
  it("adds the deterministic FIFO wait to S and applies the exponential tail to the random part only", () => {
    const T = 10_000;
    expect(latencyPercentileMs(S, 0, 100, 0.5, T)).toBeCloseTo(
      S + 100 * Math.LN2,
    );
    expect(latencyPercentileMs(S, 0, 100, 0.99, T)).toBeCloseTo(
      S + 100 * Math.log(100),
    );
    expect(latencyPercentileMs(S, 300, 100, 0.99, T)).toBeCloseTo(
      S + 300 + 100 * Math.log(100),
    );
  });

  it("never reports a successful request waiting longer than the timeout", () => {
    expect(latencyPercentileMs(S, 0, 1e9, 0.99, 500)).toBeCloseTo(S + 500);
  });

  it("an idle node reports p50 = p99 = S", () => {
    const idle = serveQueue(base);
    expect(idle.p50Ms).toBe(S);
    expect(idle.p99Ms).toBe(S);
    expect(settled(0.01).p99Ms).toBeLessThan(S * 1.1);
  });
});

describe("steady state below saturation", () => {
  it("latency at 90% utilization is about 9× worse than at 10% (single server)", () => {
    // Sakasegawa with c = 1: W ≈ 10·S at ρ = 0.9 and ≈ 1.11·S at ρ = 0.1.
    const low = settled(0.1, { timeoutMs: 60_000 });
    const high = settled(0.9, { timeoutMs: 60_000 });
    expect(low.responseMs).toBeCloseTo(S / 0.9, 1);
    expect(relativeDiff(high.responseMs, 10 * S)).toBeLessThan(0.01);
    const ratio = high.responseMs / low.responseMs;
    expect(ratio).toBeGreaterThan(8);
    expect(ratio).toBeLessThan(10);
  });

  it("latency rises sharply past 90% utilization", () => {
    const w = (rho: number) =>
      settled(rho, { timeoutMs: 600_000, queueCapacity: 10_000 }).responseMs;
    expect(w(0.98) / w(0.9)).toBeGreaterThan(4);
    expect(w(0.9) - w(0.5)).toBeGreaterThan(w(0.5) - w(0.1));
  });

  it("one Puma-like instance (c = 3, S = 200 ms) at ρ = 0.9 waits ≈ 550 ms", () => {
    const r = settled(0.9, {
      servers: 3,
      serviceTimeMs: 200,
      queueCapacity: 511,
      timeoutMs: 30_000,
    });
    expect(relativeDiff(r.waitMs, 550)).toBeLessThan(0.01);
  });

  it("doubling servers at the same load lowers utilization and latency", () => {
    const load = 0.8 * capacityOf(base);
    const one = simulate({ ...base, arrivalRate: load }, 500).at(-1)!;
    const two = simulate({ ...base, arrivalRate: load, servers: 2 }, 500).at(
      -1,
    )!;
    expect(two.utilization).toBeCloseTo(one.utilization / 2);
    expect(two.responseMs).toBeLessThan(one.responseMs);
    expect(two.p99Ms).toBeLessThan(one.p99Ms);
  });

  it("settles to serving every request with a Little's-law queue and a purely exponential wait", () => {
    const r = settled(0.5, { timeoutMs: 60_000 });
    expect(r.servedRate).toBeCloseTo(25, 6);
    expect(r.errorRate).toBeCloseTo(0, 6);
    // Lq = λ × Wq = 25 req/s × 20 ms = 0.5 requests.
    expect(r.queueDepth).toBeCloseTo(0.5, 6);
    expect(r.fifoWaitMs).toBeCloseTo(0, 6);
  });

  it("moves toward the steady state over time instead of jumping to it", () => {
    const ticks = simulate(base, 50, 0.9);
    const target = steadyQueueLength(0.9, 1);
    expect(ticks[0]!.queueDepth).toBeLessThan(target / 2);
    for (let i = 1; i < ticks.length; i++) {
      expect(ticks[i]!.queueDepth).toBeGreaterThanOrEqual(
        ticks[i - 1]!.queueDepth - 1e-9,
      );
    }
    expect(ticks.at(-1)!.queueDepth).toBeLessThanOrEqual(target + 1e-9);
  });

  it("times out the tail of requests whose wait exceeds the timeout, e^(−T/Wq)", () => {
    // ρ = 0.99: Wq = 99 × 20 ms ≈ 2 s, so a 1 s timeout loses e^(−1/1.98) ≈ 60%.
    const r = settled(0.99, { queueCapacity: 10_000 });
    const outflow = r.servedRate + r.timedOutRate;
    expect(r.timedOutRate / outflow).toBeCloseTo(
      Math.exp(-base.timeoutMs / r.randomWaitMs),
      3,
    );
    expect(r.droppedRate).toBe(0);
  });
});

describe("one continuous model across ρ = 1", () => {
  it("metrics at ρ = 0.99 and ρ = 1.01 are close after the same simulated time", () => {
    const input = { ...base, queueCapacity: 500, timeoutMs: 60_000 };
    // Over the first 10 s the queues grow almost alike (old model: ~0 vs a
    // full queue). Their drifts differ by 2% of capacity, so the gap widens
    // only slowly afterwards.
    for (const ticks of [1, 10, 50, 100]) {
      const below = simulate(input, ticks, 0.99).at(-1)!;
      const above = simulate(input, ticks, 1.01).at(-1)!;
      expect(relativeDiff(below.queueDepth, above.queueDepth)).toBeLessThan(
        0.25,
      );
      expect(relativeDiff(below.p99Ms, above.p99Ms)).toBeLessThan(0.25);
    }
    for (const ticks of [1, 10, 100, 600]) {
      const below = simulate(input, ticks, 0.99).at(-1)!;
      const above = simulate(input, ticks, 1.01).at(-1)!;
      expect(relativeDiff(below.servedRate, above.servedRate)).toBeLessThan(
        0.02,
      );
      expect(Math.abs(below.errorRate - above.errorRate)).toBeLessThan(
        0.01 * below.arrivalRate,
      );
    }
  });

  it("the gap closes as both loads approach ρ = 1 (continuity)", () => {
    const input = { ...base, queueCapacity: 500, timeoutMs: 60_000 };
    const below = simulate(input, 600, 0.9995).at(-1)!;
    const above = simulate(input, 600, 1.0005).at(-1)!;
    expect(relativeDiff(below.queueDepth, above.queueDepth)).toBeLessThan(0.05);
    expect(relativeDiff(below.p99Ms, above.p99Ms)).toBeLessThan(0.05);
  });

  it("does not jump just below saturation: ρ = 0.999 starts with a short queue and few errors", () => {
    const r = simulate(
      { ...base, servers: 3, serviceTimeMs: 200, queueCapacity: 511 },
      10,
      0.999,
    ).at(-1)!;
    expect(r.queueDepth).toBeLessThan(50);
    expect(r.errorRate / r.arrivalRate).toBeLessThan(0.01);
  });

  it("queue depth never exceeds the queue capacity", () => {
    for (const rho of [0.5, 0.9, 0.99, 0.999, 1, 1.001, 1.5, 5, 100]) {
      for (const start of [0, 50, 10_000]) {
        const ticks = simulate({ ...base, inSystem: start }, 300, rho);
        for (const t of ticks) {
          expect(t.queueDepth).toBeLessThanOrEqual(base.queueCapacity);
        }
      }
    }
  });

  it("conserves requests every tick: at node + arrivals = at node after + served + timed out + dropped", () => {
    let inSystem = 30;
    for (const rate of [400, 400, 10, 49, 51, 0]) {
      const input = { ...base, arrivalRate: rate, inSystem };
      const r = serveQueue(input);
      expect(
        r.inSystem + (r.servedRate + r.timedOutRate + r.droppedRate) * 0.1,
      ).toBeCloseTo(inSystem + rate * 0.1, 9);
      inSystem = r.inSystem;
    }
  });
});

describe("overload", () => {
  it("above 100% utilization, queue depth grows tick over tick until the queue is full", () => {
    const ticks = simulate(base, 100, 1.4);
    const depths = ticks.map((t) => t.queueDepth);
    for (let i = 1; i < depths.length; i++) {
      if (depths[i - 1]! < base.queueCapacity - 1) {
        expect(depths[i]!).toBeGreaterThan(depths[i - 1]!);
      }
    }
    expect(depths.at(-1)!).toBeCloseTo(base.queueCapacity, 6);
  });

  it("when the queue is full, errors appear and the served rate caps at capacity", () => {
    const ticks = simulate(
      { ...base, queueCapacity: 50, timeoutMs: 60_000 },
      200,
      1.6,
    );
    expect(ticks[0]!.errorRate).toBeCloseTo(0, 6);
    const full = ticks.at(-1)!;
    const capacity = capacityOf(base);
    expect(full.droppedRate).toBeGreaterThan(0);
    expect(full.servedRate).toBeLessThanOrEqual(capacity);
    // With 50 waiting, the servers are busy ~98% of the time (Lq = ρ²/(1−ρ)).
    expect(full.servedRate).toBeGreaterThan(0.97 * capacity);
    expect(full.servedRate + full.errorRate).toBeCloseTo(full.arrivalRate, 6);
  });

  it("times out nearly everything once the wait is far past the timeout", () => {
    const r = simulate(
      { ...base, queueCapacity: 10_000, timeoutMs: 1_000 },
      600,
      3,
    ).at(-1)!;
    // A queue of thousands at 50 req/s is a wait of over a minute.
    expect(r.waitMs).toBeGreaterThan(60_000);
    expect(r.servedRate).toBeLessThan(0.02 * capacityOf(base));
    expect(r.p99Ms).toBeLessThanOrEqual(S + 1_000);
  });
});

describe("saturated: a full queue's wait is FIFO, not random", () => {
  // One Puma-like instance: c = 3, S = 200 ms (15 req/s), the nginx backlog
  // of 511 and a 30 s timeout (fixtures matching components/server.json).
  const puma: QueueInput = {
    ...base,
    servers: 3,
    serviceTimeMs: 200,
    queueCapacity: 511,
    timeoutMs: 30_000,
  };
  const fullAt = (input: QueueInput, rho: number) =>
    simulate(input, 3_000, rho).at(-1)!;

  it("queue wait longer than the timeout → goodput near zero while servers stay busy", () => {
    // ρ = 2: the full queue is 511 / 15 ≈ 34 s of work, past the 30 s timeout.
    const r = fullAt(puma, 2);
    const capacity = capacityOf(puma);
    expect(r.queueDepth).toBeCloseTo(511, 3);
    expect(r.waitMs).toBeGreaterThan(30_000);
    // Everyone in a full FIFO queue waits about the same: deterministic.
    expect(r.fifoWaitMs).toBeGreaterThan(0.99 * r.waitMs);
    // The servers still work at capacity, but on requests that already timed out.
    expect(r.servedRate + r.timedOutRate).toBeGreaterThan(0.98 * capacity);
    expect(r.servedRate).toBeLessThan(0.01 * capacity);
    expect(r.timedOutRate).toBeGreaterThan(0.98 * capacity);
  });

  it("a full queue whose wait is under the timeout serves nearly everything it admits", () => {
    // Same overload with a 60 s timeout: 34 s of wait is slow but in time.
    const r = fullAt({ ...puma, timeoutMs: 60_000 }, 2);
    expect(r.timedOutRate).toBeLessThan(1e-6);
    expect(r.servedRate).toBeGreaterThan(0.98 * capacityOf(puma));
    expect(r.droppedRate).toBeCloseTo(r.arrivalRate - r.servedRate, 6);
  });

  it("goodput falls off a cliff as the full-queue wait crosses the timeout", () => {
    // 511 / 15 req/s ≈ 34.07 s: just under and just over that timeout.
    const under = fullAt({ ...puma, timeoutMs: 36_000 }, 2);
    const over = fullAt({ ...puma, timeoutMs: 32_000 }, 2);
    expect(under.servedRate).toBeGreaterThan(0.95 * capacityOf(puma));
    expect(over.servedRate).toBeLessThan(0.05 * capacityOf(puma));
  });

  it("the random share of the wait shrinks as the queue fills", () => {
    const ticks = simulate({ ...puma, timeoutMs: 600_000 }, 600, 2);
    const randomShare = ticks
      .filter((t) => t.waitMs > 0)
      .map((t) => t.randomWaitMs / t.waitMs);
    const late = randomShare.at(-1)!;
    expect(late).toBeLessThan(0.01);
    expect(Math.max(...randomShare)).toBeGreaterThan(0.5);
  });

  it("well below a full queue, the steady state keeps its exponential wait", () => {
    // ρ = 0.9 at c = 3 holds ~7 waiting of 511: nowhere near full.
    const r = fullAt(puma, 0.9);
    expect(r.queueDepth).toBeLessThan(20);
    expect(r.fifoWaitMs).toBeLessThan(1e-6 * r.waitMs + 1e-9);
    expect(r.randomWaitMs).toBeCloseTo(sakasegawaWaitMs(0.9, 3, 200), 3);
  });
});

describe("draining a backlog", () => {
  it("serves at about full capacity and reports a near-deterministic FIFO wait", () => {
    // Dozens of requests queued, load has dropped to 20% of capacity.
    const drainBase = { ...base, timeoutMs: 60_000 };
    const backlog = simulate({ ...drainBase, arrivalRate: 75 }, 30).at(-1)!;
    expect(backlog.queueDepth).toBeGreaterThan(60);
    const r = serveQueue({
      ...drainBase,
      arrivalRate: 0.2 * capacityOf(base),
      inSystem: backlog.inSystem,
    });
    const capacity = capacityOf(base);
    expect(r.servedRate).toBeGreaterThan(0.97 * capacity);
    // p ≈ S + backlog / capacity, plus the steady-state tail at ρ = 0.2.
    // The mean wait is the queue ahead of you over the rate it drains at.
    const meanWaitMs = (r.queueDepth / r.servedRate) * 1_000;
    const tail = sakasegawaWaitMs(0.2, 1, S);
    expect(r.waitMs).toBeCloseTo(meanWaitMs, 3);
    expect(r.randomWaitMs).toBeCloseTo(tail, 6);
    expect(r.fifoWaitMs).toBeCloseTo(meanWaitMs - tail, 3);
    expect(r.p50Ms).toBeCloseTo(S + r.fifoWaitMs + tail * Math.LN2, 6);
    expect(r.p99Ms).toBeCloseTo(S + r.fifoWaitMs + tail * Math.log(100), 6);
    // Nearly deterministic: the spread is the small steady-state tail.
    expect(r.p99Ms - r.p50Ms).toBeLessThan(0.1 * r.p50Ms);
  });

  it("drains to the steady state once load falls", () => {
    const drainBase = { ...base, timeoutMs: 60_000 };
    const overloaded = simulate({ ...drainBase, arrivalRate: 75 }, 30).at(-1)!;
    const ticks = simulate(
      { ...drainBase, arrivalRate: 10, inSystem: overloaded.inSystem },
      200,
    );
    expect(ticks[0]!.servedRate).toBeGreaterThan(45);
    const last = ticks.at(-1)!;
    expect(last.servedRate).toBeCloseTo(10, 6);
    expect(last.queueDepth).toBeCloseTo(steadyQueueLength(0.2, 1), 6);
  });
});

describe("serveQueue with sync calls", () => {
  const base = {
    servers: 2,
    serviceTimeMs: 20,
    queueCapacity: 50,
    timeoutMs: 400,
    dtSeconds: 0.1,
  };
  // Run to the steady state at ρ ≈ 0.9 on S_eff = 20 + D.
  const steady = (downstreamMs: number) => {
    const arrivalRate = (0.9 * 2 * 1000) / (20 + downstreamMs);
    let r = serveQueue({ ...base, arrivalRate, downstreamMs, inSystem: 0 });
    for (let i = 0; i < 5_000; i++)
      r = serveQueue({
        ...base,
        arrivalRate,
        downstreamMs,
        inSystem: r.inSystem,
      });
    return r;
  };

  it("times out P(wait > T − D) and still works on all of them", () => {
    const D = 100;
    const r = steady(D);
    expect(r.effectiveServiceMs).toBe(120);
    const exceeds = (limit: number) =>
      r.fifoWaitMs >= limit
        ? 1
        : Math.exp(-(limit - r.fifoWaitMs) / r.randomWaitMs);
    const outflow = r.servedRate + r.timedOutRate;
    expect(r.timedOutRate / outflow).toBeCloseTo(exceeds(400 - D), 9);
    // Those that waited past T itself as well as those that failed mid-call:
    // the node does not know its client gave up.
    expect(exceeds(400)).toBeGreaterThan(0);
    expect(r.abandonedRate).toBe(r.timedOutRate);
  });

  it("holds only own work: N = Lq + c·ρ·S/S_eff, and the rest of the busy threads are inCall", () => {
    const D = 100;
    const r = steady(D);
    const outflow = r.servedRate + r.timedOutRate;
    // Busy threads c·ρ split S : D between own work and calls.
    expect(r.utilization).toBeCloseTo(0.9, 6);
    expect(r.inSystem).toBeCloseTo(r.queueDepth + 2 * 0.9 * (20 / 120), 6);
    expect(r.inCall).toBeCloseTo(2 * 0.9 * (D / 120), 6);
    // Little's law: what is handed on per second × D.
    expect(r.inCall).toBeCloseTo((outflow * D) / 1000, 6);
    // Own work drains on the threads not in a call, at service time S.
    expect(r.inSystem - r.queueDepth).toBeCloseTo((outflow * 20) / 1000, 6);
  });

  it("with no downstream nothing is in a call and the model is the plain M/M/c", () => {
    const r = steady(0);
    expect(r.inCall).toBe(0);
    expect(r.inSystem).toBeCloseTo(r.queueDepth + 2 * 0.9, 6);
  });

  it("with no downstream a timed-out request is still worked on, calling nothing", () => {
    const r = steady(0);
    expect(r.timedOutRate).toBeGreaterThan(0);
    expect(r.abandonedRate).toBe(r.timedOutRate);
    expect(r.inCall).toBe(0);
  });
});
