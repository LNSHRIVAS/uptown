// Tick-time benchmark: `pnpm --filter @uptown/sim bench`.
//
// Runs the largest scenario in packages/content (most nodes), every other
// scenario, and a generated ~40-node town (cli/large-town.ts) headless, and
// reports the wall time of one step() in ms. The game's worker runs
// 10 ticks per simulated second × speed, so at 10× it needs 100 ticks per
// wall second; the budget column says what share of one 60 fps frame those
// ticks take.
import { readdir, readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import {
  advanceScenario,
  parseScenario,
  startScenario,
  type Scenario,
} from "../src/index";
import { largeTownScenario } from "./large-town";

const SPEED = 10; // the game's fastest speed
const FRAME_MS = 1000 / 60;
const LARGE_TOWN_SECONDS = 600;

interface Result {
  readonly label: string;
  readonly nodes: number;
  readonly ticks: number;
  readonly meanMs: number;
  readonly p99Ms: number;
  readonly maxMs: number;
}

function bench(label: string, scenario: Scenario): Result {
  const ticks = scenario.durationSeconds * 10;
  // Warm up the JIT on a full run first, then time a second one.
  for (let pass = 0; pass < 2; pass++) {
    let run = startScenario(scenario);
    const times = new Float64Array(ticks);
    for (let i = 0; i < ticks; i++) {
      const t0 = performance.now();
      run = advanceScenario(run).run;
      times[i] = performance.now() - t0;
    }
    if (pass === 1) {
      const sorted = Float64Array.from(times).sort();
      const sum = times.reduce((a, b) => a + b, 0);
      return {
        label,
        nodes: scenario.topology.nodes.length,
        ticks,
        meanMs: sum / ticks,
        p99Ms: sorted[Math.floor(0.99 * (ticks - 1))]!,
        maxMs: sorted[ticks - 1]!,
      };
    }
  }
  throw new Error("unreachable");
}

async function main(): Promise<void> {
  const dir = resolve(import.meta.dirname, "../../content/scenarios");
  const files = (await readdir(dir)).filter((f) => f.endsWith(".json"));
  const scenarios = await Promise.all(
    files.map(async (f) => ({
      label: basename(f, ".json"),
      scenario: parseScenario(
        JSON.parse(await readFile(resolve(dir, f), "utf8")),
      ),
    })),
  );
  scenarios.sort(
    (a, b) =>
      b.scenario.topology.nodes.length - a.scenario.topology.nodes.length ||
      a.label.localeCompare(b.label),
  );
  const results = [
    bench(
      "large-town (generated)",
      parseScenario(largeTownScenario(LARGE_TOWN_SECONDS)),
    ),
    ...scenarios.map(({ label, scenario }) => bench(label, scenario)),
  ];

  const ticksPerFrame = (10 * SPEED) / 60;
  console.log(
    `Node ${process.version}. ms per tick; "10× frame" = mean × ${ticksPerFrame.toFixed(2)} ticks per 60 fps frame at ${SPEED}× (budget ${FRAME_MS.toFixed(1)} ms).`,
  );
  console.log();
  const header = [
    "scenario",
    "nodes",
    "ticks",
    "mean",
    "p99",
    "max",
    "10× frame",
    "of frame",
  ];
  const rows = results.map((r) => {
    const frame = r.meanMs * ticksPerFrame;
    return [
      r.label,
      String(r.nodes),
      String(r.ticks),
      r.meanMs.toFixed(3),
      r.p99Ms.toFixed(3),
      r.maxMs.toFixed(3),
      frame.toFixed(3),
      `${((100 * frame) / FRAME_MS).toFixed(1)}%`,
    ];
  });
  const widths = header.map((h, i) =>
    Math.max(h.length, ...rows.map((r) => r[i]!.length)),
  );
  const line = (cells: string[]) =>
    cells
      .map((c, i) => (i === 0 ? c.padEnd(widths[i]!) : c.padStart(widths[i]!)))
      .join("  ");
  console.log(line(header));
  for (const row of rows) console.log(line(row));
}

await main();
