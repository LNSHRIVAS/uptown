// The generic queueing node: one tick of a pool of c identical instances in
// front of a shared, bounded FIFO queue. Pure functions over plain numbers.
//
// Two regimes (CLAUDE.md, Simulation model):
// - Steady state (no backlog, ρ < 1): waiting time from the Sakasegawa M/M/c
//   approximation. Requests whose wait would exceed the timeout fail.
// - Backlogged (ρ ≥ 1, or still draining an earlier backlog): the queue is
//   tracked as a request count that grows by (λ − capacity) × dt, waiting
//   time is backlog / capacity, and the queue is bounded both by its capacity
//   (excess dropped) and by the timeout (requests that cannot be served in
//   time fail).

/** Everything one node needs for one tick. Units: req/s, ms, s, requests. */
export interface QueueInput {
  /** λ: requests arriving per second this tick. */
  readonly arrivalRate: number;
  /** c: identical instances serving the queue. */
  readonly instances: number;
  /** μ: requests one instance completes per second. */
  readonly throughputPerInstance: number;
  /** S: mean service time without queueing, ms. */
  readonly serviceTimeMs: number;
  /** Most requests that can wait in the queue. */
  readonly queueCapacity: number;
  /** A request that would wait longer than this fails, ms. */
  readonly timeoutMs: number;
  /** Length of the tick, s. */
  readonly dtSeconds: number;
  /** Requests already queued from earlier ticks. */
  readonly backlog: number;
}

/** What happened at the node this tick. Rates are averaged over the tick. */
export interface QueueResult {
  readonly arrivalRate: number;
  /** Requests completed per second (forwarded downstream). */
  readonly servedRate: number;
  /** Requests per second that did not fit in the queue. */
  readonly droppedRate: number;
  /** Requests per second that waited past the timeout. */
  readonly timedOutRate: number;
  /** droppedRate + timedOutRate. */
  readonly errorRate: number;
  /** ρ = λ / (c × μ). Can exceed 1. */
  readonly utilization: number;
  /** Requests left queued at the end of the tick, carried to the next one. */
  readonly backlog: number;
  /** Mean requests waiting: the backlog, or λ × Wq in steady state. */
  readonly queueDepth: number;
  /** Wq: mean queueing delay, ms. */
  readonly waitMs: number;
  /** W = S + Wq: mean response time, ms. */
  readonly responseMs: number;
  readonly p50Ms: number;
  readonly p99Ms: number;
}

const MS_PER_SECOND = 1_000;

/**
 * Sakasegawa's (1977) approximation of the mean M/M/c waiting time,
 * Wq ≈ S × ρ^(√(2(c+1)) − 1) / (c × (1 − ρ)). Exact for c = 1. Only valid
 * for 0 ≤ ρ < 1; returns Infinity at or above saturation.
 */
export function sakasegawaWaitMs(
  utilization: number,
  instances: number,
  serviceTimeMs: number,
): number {
  if (utilization <= 0) return 0;
  if (utilization >= 1) return Number.POSITIVE_INFINITY;
  const exponent = Math.sqrt(2 * (instances + 1)) - 1;
  return (
    (serviceTimeMs * utilization ** exponent) / (instances * (1 - utilization))
  );
}

/**
 * The q-th percentile response time. Service time is taken as fixed and only
 * the queueing delay as exponential with mean Wq, so
 * pX = S + Wq × ln(1 / (1 − q)): an idle node reports pX = S. Requests that
 * would wait past the timeout fail rather than succeed slowly, so the
 * queueing part is capped at the timeout.
 */
export function latencyPercentileMs(
  serviceTimeMs: number,
  waitMs: number,
  quantile: number,
  timeoutMs: number,
): number {
  const tail = waitMs * Math.log(1 / (1 - quantile));
  return serviceTimeMs + Math.min(tail, timeoutMs);
}

/** Runs one node for one tick. Does not modify its input. */
export function serveQueue(input: QueueInput): QueueResult {
  const {
    arrivalRate,
    instances,
    throughputPerInstance,
    serviceTimeMs,
    queueCapacity,
    timeoutMs,
    dtSeconds,
    backlog,
  } = input;
  const capacity = instances * throughputPerInstance;
  const utilization = arrivalRate / capacity;

  let servedRate: number;
  let droppedRate = 0;
  let timedOutRate: number;
  let nextBacklog = 0;
  let queueDepth: number;
  let waitMs: number;

  if (backlog <= 0 && utilization < 1) {
    // Steady state. The queue holds λ × Wq requests on average (Little's
    // law) but none is carried over: the flow model serves them within it.
    waitMs = sakasegawaWaitMs(utilization, instances, serviceTimeMs);
    // With an exponential wait of mean Wq, P(wait > T) = e^(−T / Wq).
    const timedOutShare = waitMs > 0 ? Math.exp(-timeoutMs / waitMs) : 0;
    timedOutRate = arrivalRate * timedOutShare;
    servedRate = arrivalRate - timedOutRate;
    queueDepth = (arrivalRate * waitMs) / MS_PER_SECOND;
  } else {
    // Backlogged: count requests through the tick.
    const waiting = backlog + arrivalRate * dtSeconds;
    const served = Math.min(waiting, capacity * dtSeconds);
    let left = waiting - served;
    const dropped = Math.max(0, left - queueCapacity);
    left -= dropped;
    // FIFO: only the first capacity × T queued requests start within T.
    const servableInTime = (capacity * timeoutMs) / MS_PER_SECOND;
    const timedOut = Math.max(0, left - servableInTime);
    left -= timedOut;

    servedRate = served / dtSeconds;
    droppedRate = dropped / dtSeconds;
    timedOutRate = timedOut / dtSeconds;
    nextBacklog = left;
    queueDepth = left;
    const backlogWaitMs = (left / capacity) * MS_PER_SECOND;
    // While draining below saturation, steady-state queueing still applies.
    waitMs = Math.max(
      backlogWaitMs,
      utilization < 1
        ? sakasegawaWaitMs(utilization, instances, serviceTimeMs)
        : 0,
    );
  }

  const errorRate = droppedRate + timedOutRate;
  return {
    arrivalRate,
    servedRate,
    droppedRate,
    timedOutRate,
    errorRate,
    utilization,
    backlog: nextBacklog,
    queueDepth,
    waitMs,
    responseMs: serviceTimeMs + waitMs,
    p50Ms: latencyPercentileMs(serviceTimeMs, waitMs, 0.5, timeoutMs),
    p99Ms: latencyPercentileMs(serviceTimeMs, waitMs, 0.99, timeoutMs),
  };
}
