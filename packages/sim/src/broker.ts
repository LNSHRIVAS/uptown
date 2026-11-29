// Message broker (a queue): its backlog, the age of its oldest message and
// how fast its consumers pull. Pure functions over plain data; the engine
// wires them in (see CLAUDE.md, "Message queue").
//
// The broker accepts what reaches it at once and holds it as a backlog. Its
// consumers (the nodes behind it) pull: a consumer takes messages until it
// holds servers × deliveryBatch of them (received, not finished), so it runs
// near full utilization however long the backlog, and never queues past
// that. A slow consumer therefore grows the broker's backlog instead of its
// own queue, and the producers never wait on it.

import {
  steadyQueueLength,
  utilizationForOccupancy,
  utilizationForQueueLength,
} from "./queue";
import type { ArrivalBucket } from "./types";

const MS_PER_SECOND = 1_000;

/** What a consumer looks like at the start of a tick, for its pull. */
export interface ConsumerState {
  /** c: its parallel servers. */
  readonly servers: number;
  /** S: its own work per message, ms. */
  readonly serviceTimeMs: number;
  /** D: its time in sync calls per message, ms. */
  readonly downstreamMs: number;
  /** Its waiting queue's capacity: the pull never fills it past this. */
  readonly queueCapacity: number;
  /** N: what it holds now (waiting or in its own work). */
  readonly inSystem: number;
}

/**
 * The rate, msg/s, a consumer pulls from a broker this tick: enough to bring
 * what it holds to its target, servers × deliveryBatch (or what its queue
 * can hold, if less), plus what it works off meanwhile. With the consumer's
 * backward-Euler step (serveQueue) N' = N + (λ − capacity·ρe(N'))·dt, this
 * λ lands it on the target exactly. The flow model's steady state is M/M/c,
 * so a consumer holding c × batch runs at the ρe whose occupancy that is
 * (≈ 97% for 3 threads holding 10 each), not 100%: the M/M/c queue stands in
 * for the received-but-not-started messages.
 */
export function pullRate(
  consumer: ConsumerState,
  deliveryBatch: number,
  dtSeconds: number,
): number {
  const { servers, serviceTimeMs, downstreamMs, queueCapacity, inSystem } =
    consumer;
  if (servers <= 0) return 0;
  const effectiveMs = serviceTimeMs + downstreamMs;
  const ownShare = serviceTimeMs / effectiveMs;
  const capacity = (servers * MS_PER_SECOND) / effectiveMs;
  const fullRho = utilizationForQueueLength(queueCapacity, servers);
  const rho = utilizationForOccupancy(
    servers * deliveryBatch,
    servers,
    ownShare,
    fullRho,
  );
  const target = steadyQueueLength(rho, servers) + servers * rho * ownShare;
  return Math.max(0, (target - inSystem) / dtSeconds + capacity * rho);
}

/** Total messages in a backlog's buckets. */
export function backlogCount(buckets: readonly ArrivalBucket[]): number {
  return buckets.reduce((sum, b) => sum + b.count, 0);
}

/**
 * Adds `count` messages that arrived evenly between fromSeconds and
 * toSeconds. Extends the newest bucket when it ends where this one starts
 * and both lie in the same simulated second, so a backlog keeps at most
 * one bucket per second.
 */
export function addArrivals(
  buckets: readonly ArrivalBucket[],
  fromSeconds: number,
  toSeconds: number,
  count: number,
): readonly ArrivalBucket[] {
  if (count <= 0) return buckets;
  const last = buckets.at(-1);
  if (
    last !== undefined &&
    last.toSeconds === fromSeconds &&
    Math.floor(last.fromSeconds) === Math.floor(fromSeconds)
  ) {
    return Object.freeze([
      ...buckets.slice(0, -1),
      Object.freeze({
        fromSeconds: last.fromSeconds,
        toSeconds,
        count: last.count + count,
      }),
    ]);
  }
  return Object.freeze([
    ...buckets,
    Object.freeze({ fromSeconds, toSeconds, count }),
  ]);
}

/**
 * Takes `count` messages off the head (oldest first, FIFO). Within a
 * bucket the messages are spread evenly, so taking part of one moves its
 * start forward by that share of its span.
 */
export function takeOldest(
  buckets: readonly ArrivalBucket[],
  count: number,
): readonly ArrivalBucket[] {
  let left = count;
  const rest: ArrivalBucket[] = [];
  for (const b of buckets) {
    if (left <= 0) {
      rest.push(b);
    } else if (b.count <= left) {
      left -= b.count;
    } else {
      const share = left / b.count;
      rest.push(
        Object.freeze({
          fromSeconds: b.fromSeconds + share * (b.toSeconds - b.fromSeconds),
          toSeconds: b.toSeconds,
          count: b.count - left,
        }),
      );
      left = 0;
    }
  }
  return Object.freeze(rest);
}

/**
 * Removes every message that arrived before `cutoffSeconds` (past its
 * retention period). Returns what is left and how many expired.
 */
export function expireBefore(
  buckets: readonly ArrivalBucket[],
  cutoffSeconds: number,
): { buckets: readonly ArrivalBucket[]; expired: number } {
  let expired = 0;
  const rest: ArrivalBucket[] = [];
  for (const b of buckets) {
    if (b.toSeconds <= cutoffSeconds) {
      expired += b.count;
    } else if (b.fromSeconds < cutoffSeconds) {
      const share =
        (cutoffSeconds - b.fromSeconds) / (b.toSeconds - b.fromSeconds);
      expired += b.count * share;
      rest.push(
        Object.freeze({
          fromSeconds: cutoffSeconds,
          toSeconds: b.toSeconds,
          count: b.count * (1 - share),
        }),
      );
    } else {
      rest.push(b);
    }
  }
  return { buckets: Object.freeze(rest), expired };
}

/** The oldest message's age at `nowSeconds`, ms; 0 for an empty backlog. */
export function oldestAgeMs(
  buckets: readonly ArrivalBucket[],
  nowSeconds: number,
): number {
  const head = buckets.find((b) => b.count > 0);
  return head === undefined
    ? 0
    : Math.max(0, nowSeconds - head.fromSeconds) * MS_PER_SECOND;
}
