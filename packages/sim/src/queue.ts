// The generic queueing node: c parallel servers (threads) in front of one
// shared, bounded FIFO queue. Pure functions over plain numbers.
//
// One continuous model on both sides of ρ = 1, the pointwise stationary
// fluid flow approximation (PSFFA; Wang, Chen & Lin, "Pointwise stationary
// fluid flow approximation for nonstationary queueing systems", 1996, after
// Tipper & Sundareshan 1990):
//
// - The node carries N, the requests at it (waiting or in service), from tick
//   to tick. N is a state, so it can only move over time.
// - N determines an effective server utilization ρe: the one whose
//   steady-state M/M/c occupancy N(ρ) = Lq(ρ) + c·ρ equals N, with Lq from
//   Sakasegawa. The servers complete c·ρe / S requests per second.
// - Two-phase sync callers: a thread is held for S_eff = S + D, its own work
//   S and then D in sync calls. A request is handed downstream as soon as
//   its own work is done, so during the call it is counted at the
//   downstream, not here. Of the c·ρe busy threads, c·ρe·S/S_eff are doing
//   own work and the rest, inCall = c·ρe·D/S_eff, are held waiting on calls.
//   N counts only the requests here, N(ρ) = Lq(ρ) + c·ρ·S/S_eff, and inCall
//   is thread occupancy: by Little's law, the rate handed on × D.
// - Each tick solves N' = N + (λ − capacity·ρe(N'))·dt (backward Euler, so
//   it is stable however short S is relative to the tick).
//
// Below saturation N settles at the steady state, where ρe = λ / capacity
// and the queue is λ·Wq. Above it, N keeps growing and ρe approaches 1. At
// ρ = 0.99 and ρ = 1.01 the drift differs by 2% of capacity, so the two
// evolve almost alike. The waiting queue Lq never exceeds the queue
// capacity: arrivals that would overflow it are dropped.

import type { DownstreamPath } from "./types";

/** Everything one node needs for one tick. Units: req/s, ms, s, requests. */
export interface QueueInput {
  /** λ: requests arriving per second this tick. */
  readonly arrivalRate: number;
  /** c: parallel servers, instances × concurrency per instance. */
  readonly servers: number;
  /** S: mean time one server takes per request, ms, not counting sync calls. */
  readonly serviceTimeMs: number;
  /**
   * D: mean time a request spends in sync calls to downstreams, ms (0 when
   * the node calls nothing). The thread is held for S_eff = S + D, and the
   * timeout covers the wait plus D. Should not exceed timeoutMs.
   */
  readonly downstreamMs?: number;
  /**
   * The paths a request here takes below it, each with its share of the
   * requests and its downstream time, ms (uncapped): a cache hit and a
   * miss, say. Shares sum to 1; a path that calls nothing has ms 0. Each
   * path is held against the timeout on its own: a request on path k fails
   * when its wait passes T − d_k, so a slow path times out even when fast
   * ones keep the mean D low. Without it, one path of D.
   */
  readonly downstreamPaths?: readonly DownstreamPath[];
  /** Most requests that can wait in the queue (not counting those in service). */
  readonly queueCapacity: number;
  /** A request whose wait plus downstream time passes this fails, ms. */
  readonly timeoutMs: number;
  /** Length of the tick, s. */
  readonly dtSeconds: number;
  /**
   * Drop requests that waited past the timeout before working on them
   * (rack-timeout's wait_timeout): the queue then holds at most what can
   * start within timeoutMs, c × T / S_eff, and arrivals beyond that are
   * turned away at no cost. Without it (the default) every request that
   * leaves the queue is worked on, stale or not.
   */
  readonly dropStale?: boolean;
  /**
   * N: requests at the node from earlier ticks, waiting or in its own work.
   * Requests in a sync call are counted at the downstream, not here.
   */
  readonly inSystem: number;
}

/** What happened at the node this tick. Rates are averaged over the tick. */
export interface QueueResult {
  readonly arrivalRate: number;
  /**
   * Requests per second that finished the node's own work in time and are
   * handed downstream (or complete here if they call nothing).
   */
  readonly servedRate: number;
  /** Requests per second turned away because the queue was full. */
  readonly droppedRate: number;
  /** Requests per second whose wait plus downstream time passed the timeout. */
  readonly timedOutRate: number;
  /**
   * The part of timedOutRate the node still works on, making its calls:
   * all of it. A request whose client gave up (its wait plus D passes T) is
   * processed anyway, as a Heroku dyno keeps working on a request after the
   * router's 30 s timeout, so its calls go on downstream as abandoned load.
   * (Its client counts it as an error once, here.)
   */
  readonly abandonedRate: number;
  /** droppedRate + timedOutRate. */
  readonly errorRate: number;
  /** ρ = λ / capacity. Can exceed 1. */
  readonly utilization: number;
  /** N at the end of the tick, carried to the next one (see QueueInput.inSystem). */
  readonly inSystem: number;
  /**
   * Threads held waiting on sync calls at the end of the tick: requests
   * handed on per second × D (Little's law). Thread occupancy, not
   * requests: those are counted at the downstreams. 0 when D = 0.
   */
  readonly inCall: number;
  /** Lq: requests waiting (not in service) at the end of the tick. */
  readonly queueDepth: number;
  /** Mean queueing delay of a request leaving now, ms: fifoWaitMs + randomWaitMs. */
  readonly waitMs: number;
  /**
   * The part of the wait that is a backlog ahead of you in FIFO order,
   * nearly deterministic: the wait beyond what the current load alone causes.
   */
  readonly fifoWaitMs: number;
  /** The part of the wait from the current load's randomness, Sakasegawa Wq. Exponential. */
  readonly randomWaitMs: number;
  /** S_eff = S + D: how long a request holds a server, ms. */
  readonly effectiveServiceMs: number;
  /** W = S_eff + Wq: mean response time, ms. */
  readonly responseMs: number;
  readonly p50Ms: number;
  readonly p99Ms: number;
}

const MS_PER_SECOND = 1_000;
// Bisection on a [0, 1] interval: 2^-100 is far below double precision, so
// the search always ends at the closest representable answer.
const BISECTION_STEPS = 100;

/** Sakasegawa's exponent √(2(c+1)): Lq ≈ ρ^k / (1 − ρ). */
function sakasegawaExponent(servers: number): number {
  return Math.sqrt(2 * (servers + 1));
}

/**
 * Sakasegawa's (1977) approximation of the mean M/M/c waiting time,
 * Wq ≈ S × ρ^(√(2(c+1)) − 1) / (c × (1 − ρ)). Exact for c = 1.
 * Returns Infinity at or above saturation.
 */
export function sakasegawaWaitMs(
  utilization: number,
  servers: number,
  serviceTimeMs: number,
): number {
  if (utilization <= 0) return 0;
  if (utilization >= 1) return Number.POSITIVE_INFINITY;
  return (
    (serviceTimeMs * utilization ** (sakasegawaExponent(servers) - 1)) /
    (servers * (1 - utilization))
  );
}

/**
 * Steady-state mean number of waiting requests, Lq = λ × Wq, which with
 * Sakasegawa's Wq is ρ^√(2(c+1)) / (1 − ρ). Independent of S.
 */
export function steadyQueueLength(
  utilization: number,
  servers: number,
): number {
  if (utilization <= 0) return 0;
  if (utilization >= 1) return Number.POSITIVE_INFINITY;
  return utilization ** sakasegawaExponent(servers) / (1 - utilization);
}

/** The utilization ρ in [0, 1) whose steady-state queue length is `queueLength`. */
export function utilizationForQueueLength(
  queueLength: number,
  servers: number,
): number {
  return solveIncreasing(
    (rho) => steadyQueueLength(rho, servers),
    queueLength,
    1,
  );
}

/**
 * The effective utilization ρe in [0, upper] at which a node holds
 * `occupancy` requests in the steady state, N(ρ) = Lq(ρ) + c·ρ·ownShare
 * (ownShare = S / S_eff: the share of busy threads doing own work, not
 * waiting on sync calls). The inverse of the occupancy serveQueue carries.
 */
export function utilizationForOccupancy(
  occupancy: number,
  servers: number,
  ownShare: number,
  upper = 1,
): number {
  return solveIncreasing(
    (rho) => steadyQueueLength(rho, servers) + servers * rho * ownShare,
    occupancy,
    upper,
  );
}

/**
 * The q-th percentile response time. The FIFO backlog wait is taken as
 * deterministic and only the random part of the wait as exponential, so
 * pX = S + fifo + random × ln(1 / (1 − q)): an idle node reports pX = S.
 * Requests that would wait past the timeout fail rather than succeed slowly,
 * so the wait is capped at the timeout.
 */
export function latencyPercentileMs(
  serviceTimeMs: number,
  fifoWaitMs: number,
  randomWaitMs: number,
  quantile: number,
  timeoutMs: number,
): number {
  const wait = fifoWaitMs + randomWaitMs * Math.log(1 / (1 - quantile));
  return serviceTimeMs + Math.min(wait, timeoutMs);
}

/** Runs one node for one tick. Does not modify its input. */
export function serveQueue(input: QueueInput): QueueResult {
  const {
    arrivalRate,
    servers,
    serviceTimeMs,
    timeoutMs,
    dtSeconds,
    inSystem,
  } = input;
  const downstreamMs = input.downstreamMs ?? 0;
  // The thread is busy for its own work plus the sync calls it waits on.
  const effectiveServiceMs = serviceTimeMs + downstreamMs;
  // What is left of the timeout for waiting in the queue once the calls are paid for.
  const waitBudgetMs = Math.max(0, timeoutMs - downstreamMs);
  const capacity = (servers * MS_PER_SECOND) / effectiveServiceMs;
  const utilization = arrivalRate / capacity;
  // Dropping stale requests bounds the queue in time: it holds at most what
  // can start within T, c × T / S_eff (at least one slot). What does not
  // fit is turned away at no cost: the same rates as dropping it at the
  // head when it is found stale, though the client is told at once here.
  const queueCapacity = input.dropStale
    ? Math.min(
        input.queueCapacity,
        Math.max(1, (capacity * timeoutMs) / MS_PER_SECOND),
      )
    : input.queueCapacity;

  // Requests here at effective utilization ρe, and what is left after a tick
  // of service at that utilization. Both increase with ρe. Of the c·ρe busy
  // threads only the share S / S_eff holds a request here; the rest are in
  // sync calls, whose requests the downstreams hold.
  const ownShare = serviceTimeMs / effectiveServiceMs;
  const occupancy = (rho: number) =>
    steadyQueueLength(rho, servers) + servers * rho * ownShare;
  const afterTick = (rho: number) =>
    occupancy(rho) + capacity * rho * dtSeconds;

  // The highest ρe the queue can hold: Lq(ρe) = queueCapacity.
  const fullRho = utilizationForQueueLength(queueCapacity, servers);
  const available = inSystem + arrivalRate * dtSeconds;
  let rho: number;
  let dropped = 0;
  if (afterTick(fullRho) <= available) {
    // The queue fills up: the servers run at fullRho and the rest is turned away.
    rho = fullRho;
    dropped = available - afterTick(fullRho);
  } else {
    rho = solveIncreasing(afterTick, available, fullRho);
  }
  const nextInSystem = Math.min(occupancy(rho), available);
  // Conservation: what came in and did not stay or get dropped left served.
  const outflowRate =
    Math.max(0, available - nextInSystem - dropped) / dtSeconds;
  const queueDepth = Math.min(steadyQueueLength(rho, servers), queueCapacity);

  // Mean wait (Little's law over the requests leaving now), split into the
  // random part the current load alone would cause and a FIFO backlog part.
  const waitMs =
    outflowRate > 0 ? (queueDepth / outflowRate) * MS_PER_SECOND : 0;
  // The random part is what the queue would hold in steady state at the
  // lower of the arrival utilization and the servers' effective one. While
  // draining (arrivals below ρe) the rest is a FIFO backlog. Using the lower
  // of the two keeps it continuous across ρ = 1.
  //
  // It is also bounded by the queue's headroom: a queue holding Lq of its
  // capacity K can only fluctuate by the K − Lq slots still free, so the
  // rest is a standing backlog everyone waits through in FIFO order. As a
  // saturated queue fills (ρe → fullRho), the wait becomes nearly
  // deterministic, Lq / capacity, and once that passes the timeout nearly
  // every request leaving times out: goodput collapses while the servers
  // stay busy. (Near ρ = 1 a real M/M/c/K queue is more spread out than
  // this; the cap then overstates how sharp the timeout cliff is.)
  const headroomWaitMs =
    outflowRate > 0
      ? (Math.max(0, queueCapacity - queueDepth) / outflowRate) * MS_PER_SECOND
      : 0;
  const randomWaitMs = Math.min(
    waitMs,
    headroomWaitMs,
    sakasegawaWaitMs(Math.min(utilization, rho), servers, effectiveServiceMs),
  );
  const fifoWaitMs = waitMs - randomWaitMs;

  // Requests leaving now whose wait plus downstream time passes the timeout
  // have failed: P(fifo + Exp(random) > T − D). For the steady state this is
  // e^(−(T − D)/Wq). With D = 0 the timeout covers the wait alone.
  //
  // Every one of them is still worked on: the node does not know its
  // client gave up (a Heroku dyno keeps working after the router's H12), so
  // its own work takes S and its calls go on downstream as abandoned load,
  // whether it waited past T itself or failed mid-call (T − D < wait ≤ T).
  // That is the thread time S_eff the capacity already charges it.
  //
  // Per path: a request on path k fails when its wait passes T − d_k, so
  // the share is Σ_k p_k × P(wait > T − d_k); a path slower than T always
  // fails. With one path of D this is P(wait > T − D).
  const timedOutShare =
    input.downstreamPaths === undefined
      ? timeoutShare(fifoWaitMs, randomWaitMs, waitBudgetMs)
      : input.downstreamPaths.reduce(
          (sum, path) =>
            sum +
            path.share *
              timeoutShare(fifoWaitMs, randomWaitMs, timeoutMs - path.ms),
          0,
        );

  const timedOutRate = outflowRate * timedOutShare;
  const droppedRate = dropped / dtSeconds;
  return {
    arrivalRate,
    servedRate: outflowRate - timedOutRate,
    droppedRate,
    timedOutRate,
    abandonedRate: timedOutRate,
    errorRate: droppedRate + timedOutRate,
    utilization,
    inSystem: nextInSystem,
    // Every request leaving holds its thread for D, as in S_eff (a request
    // that timed out in the queue included, the same simplification as for
    // its share of the servers' time).
    inCall: (outflowRate * downstreamMs) / MS_PER_SECOND,
    queueDepth,
    waitMs,
    fifoWaitMs,
    randomWaitMs,
    effectiveServiceMs,
    responseMs: effectiveServiceMs + waitMs,
    // Successful requests waited at most T − D, so they finish within T.
    p50Ms: latencyPercentileMs(
      effectiveServiceMs,
      fifoWaitMs,
      randomWaitMs,
      0.5,
      waitBudgetMs,
    ),
    p99Ms: latencyPercentileMs(
      effectiveServiceMs,
      fifoWaitMs,
      randomWaitMs,
      0.99,
      waitBudgetMs,
    ),
  };
}

/**
 * The share of requests whose wait passes `limitMs`, P(fifo + Exp(random) >
 * limit): 1 when the FIFO backlog alone reaches it (or the limit is 0 or
 * below, as for a downstream path slower than the timeout), else the
 * exponential tail of the random part.
 */
export function timeoutShare(
  fifoWaitMs: number,
  randomWaitMs: number,
  limitMs: number,
): number {
  if (fifoWaitMs >= limitMs) return 1;
  if (randomWaitMs > 0) return Math.exp(-(limitMs - fifoWaitMs) / randomWaitMs);
  return 0;
}

/**
 * Finds x in [0, upper] with f(x) = target for an increasing f, by bisection.
 * Returns the lower end of the final bracket, so f(x) ≤ target. Deterministic.
 */
function solveIncreasing(
  f: (x: number) => number,
  target: number,
  upper: number,
): number {
  if (target <= 0) return 0;
  let lo = 0;
  let hi = upper;
  for (let i = 0; i < BISECTION_STEPS; i++) {
    const mid = (lo + hi) / 2;
    if (f(mid) <= target) lo = mid;
    else hi = mid;
  }
  return lo;
}
