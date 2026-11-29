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
const NODE_COLUMNS: readonly Column[] = [
  { header: "util", width: 6 },
  { header: "queue", width: 6 },
];
const SEPARATOR = " │ ";
const PERCENT = 100;

/** The table's header lines: a row of node names over their columns, then column names. */
export function reportHeader(topology: Topology): string {
  const system = SYSTEM_COLUMNS.map((c) => c.header.padStart(c.width)).join(
    " ",
  );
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

/** One row: system totals, then each node's utilization and queue depth. */
export function reportRow(snapshot: Snapshot): string {
  const { totals } = snapshot;
  const nothingDone = totals.throughput === 0;
  const system = [
    fixed(snapshot.timeSeconds, 0),
    fixed(totals.offeredRate, 1),
    fixed(totals.throughput, 1),
    fixed(totals.errorRate, 1),
    `${fixed(totals.errorFraction * PERCENT, 0)}%`,
    nothingDone ? "—" : fixed(totals.p50Ms, 0),
    nothingDone ? "—" : fixed(totals.p99Ms, 0),
    fixed(totals.costPerMonth, 2),
  ]
    .map((cell, i) => cell.padStart(SYSTEM_COLUMNS[i]!.width))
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
