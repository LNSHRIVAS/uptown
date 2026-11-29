// The last HISTORY_SECONDS simulated seconds of each node's utilization,
// p99 and error rate, one sample per simulated second, for the engineer
// panel's sparklines. Plain data and pure functions: the worker folds each
// snapshot in and posts the samples with every frame.
import type { Snapshot } from "@uptown/sim";
import {
  HISTORY_SECONDS,
  type HistorySample,
  type NodeSample,
} from "../worker-api";

/** The finished samples, oldest first, and the second being gathered. */
export interface History {
  readonly samples: readonly HistorySample[];
  /** Running sums for the current second, by node id. */
  readonly open: OpenSecond | null;
}

interface OpenSecond {
  /** The simulated second being gathered: ticks ending in (second − 1, second]. */
  readonly second: number;
  readonly ticks: number;
  readonly nodes: Readonly<Record<string, NodeSums>>;
}

interface NodeSums {
  readonly utilization: number;
  readonly errorRate: number;
  /** Sum and count of the ticks that had a p99 (null is no data). */
  readonly p99Sum: number;
  readonly p99Ticks: number;
}

export const emptyHistory: History = { samples: [], open: null };

/**
 * Folds one tick's snapshot in. A sample is each node's mean over the
 * second's ticks (p99 over the ticks that had one; null if none did); it
 * is finished when the snapshot ending that second arrives. Only the last
 * `windowSeconds` samples are kept.
 */
export function addSnapshot(
  history: History,
  snapshot: Snapshot,
  windowSeconds: number = HISTORY_SECONDS,
): History {
  const second = Math.ceil(snapshot.timeSeconds - 1e-9);
  let open = history.open;
  let samples = history.samples;
  // A tick of a new second closes the old one (e.g. after a dropped tick).
  if (open !== null && open.second !== second) {
    samples = keep([...samples, close(open)], windowSeconds);
    open = null;
  }
  const prev = open?.nodes ?? {};
  const nodes: Record<string, NodeSums> = {};
  for (const m of snapshot.nodes) {
    const p = prev[m.nodeId];
    nodes[m.nodeId] = {
      utilization: (p?.utilization ?? 0) + m.utilization,
      errorRate: (p?.errorRate ?? 0) + m.errorRate,
      p99Sum: (p?.p99Sum ?? 0) + (m.p99Ms ?? 0),
      p99Ticks: (p?.p99Ticks ?? 0) + (m.p99Ms === null ? 0 : 1),
    };
  }
  open = { second, ticks: (open?.ticks ?? 0) + 1, nodes };
  // The tick that ends the second finishes its sample.
  if (Math.abs(snapshot.timeSeconds - second) < 1e-9) {
    return {
      samples: keep([...samples, close(open)], windowSeconds),
      open: null,
    };
  }
  return { samples, open };
}

function close(open: OpenSecond): HistorySample {
  const nodes: Record<string, NodeSample> = {};
  for (const [id, s] of Object.entries(open.nodes)) {
    nodes[id] = {
      utilization: s.utilization / open.ticks,
      errorRate: s.errorRate / open.ticks,
      p99Ms: s.p99Ticks === 0 ? null : s.p99Sum / s.p99Ticks,
    };
  }
  return { timeSeconds: open.second, nodes };
}

function keep(
  samples: readonly HistorySample[],
  windowSeconds: number,
): readonly HistorySample[] {
  return samples.length > windowSeconds
    ? samples.slice(samples.length - windowSeconds)
    : samples;
}
