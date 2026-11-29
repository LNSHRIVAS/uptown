// A compact text table of snapshots, one row per simulated second, for the
// headless scenario runner. Pure string formatting.

import type { Snapshot, Topology } from "./types";

interface Column {
  readonly header: string;
  readonly width: number;
}

const SYSTEM_COLUMNS: readonly Column[] = [
  { header: "t s", width: 5 },
  { header: "offered", width: 8 },
  { header: "ok/s", width: 7 },
  { header: "err/s", width: 7 },
  { header: "err%", width: 6 },
  { header: "p50 ms", width: 8 },
  { header: "p99 ms", width: 8 },
  { header: "$/month", width: 8 },
];
// Shown when the topology has background jobs (an async edge or a broker).
const JOB_COLUMNS: readonly Column[] = [
  { header: "jobs/s", width: 7 },
  { header: "backlog", width: 8 },
  { header: "age s", width: 6 },
];
const NODE_COLUMNS: readonly Column[] = [
  { header: "util", width: 6 },
  { header: "queue", width: 6 },
];
const SEPARATOR = " │ ";
// A latency with no successful requests behind it (null in the snapshot).
const NO_DATA = "—";
const PERCENT = 100;
const MS_PER_SECOND = 1_000;

/** Whether a topology makes background jobs: an async edge or a broker. */
export function hasJobs(topology: Topology): boolean {
  return (
    topology.edges.some((e) => e.mode === "async") ||
    topology.nodes.some((n) => n.spec.broker === true)
  );
}

function systemColumns(jobs: boolean): readonly Column[] {
  return jobs ? [...SYSTEM_COLUMNS, ...JOB_COLUMNS] : SYSTEM_COLUMNS;
}

/**
 * The table's header lines: a row of node names over their columns, then
 * column names. A topology with jobs (hasJobs) adds the job columns: jobs
 * completed per second, jobs held (broker backlogs and work in progress)
 * and the oldest message's age.
 */
export function reportHeader(topology: Topology): string {
  const system = systemColumns(hasJobs(topology))
    .map((c) => c.header.padStart(c.width))
    .join(" ");
  const nodeWidth = NODE_COLUMNS.reduce((w, c) => w + c.width + 1, -1);
  const names = [
    " ".repeat(system.length),
    ...topology.nodes.map((n) => n.id.slice(0, nodeWidth).padStart(nodeWidth)),
  ].join(SEPARATOR);
  const columns = [
    system,
    ...topology.nodes.map(() =>
      NODE_COLUMNS.map((c) => c.header.padStart(c.width)).join(" "),
    ),
  ].join(SEPARATOR);
  return `${names}\n${columns}`;
}

/**
 * One row: system totals, then each node's utilization and queue depth (a
 * broker's backlog). `jobs` adds the job columns, as for reportHeader.
 */
export function reportRow(snapshot: Snapshot, jobs = false): string {
  const { totals } = snapshot;
  const system = [
    fixed(snapshot.timeSeconds, 0),
    fixed(totals.offeredRate, 1),
    fixed(totals.throughput, 1),
    fixed(totals.errorRate, 1),
    `${fixed(totals.errorFraction * PERCENT, 0)}%`,
    totals.p50Ms === null ? NO_DATA : fixed(totals.p50Ms, 0),
    totals.p99Ms === null ? NO_DATA : fixed(totals.p99Ms, 0),
    fixed(totals.costPerMonth, 2),
    ...(jobs
      ? [
          fixed(totals.jobs.completedRate, 1),
          fixed(totals.jobs.inSystem, 0),
          fixed(totals.jobs.oldestMessageAgeMs / MS_PER_SECOND, 0),
        ]
      : []),
  ]
    .map((cell, i) => cell.padStart(systemColumns(jobs)[i]!.width))
    .join(" ");
  const nodes = snapshot.nodes.map((n) =>
    (n.down
      ? ["down", "—"]
      : [`${fixed(n.utilization * PERCENT, 0)}%`, fixed(n.queueDepth, 0)]
    )
      .map((cell, i) => cell.padStart(NODE_COLUMNS[i]!.width))
      .join(" "),
  );
  return [system, ...nodes].join(SEPARATOR);
}

function fixed(x: number, digits: number): string {
  return x.toFixed(digits);
}
