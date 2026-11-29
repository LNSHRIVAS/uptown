// Headless scenario runner: `pnpm --filter @uptown/sim scenario <file> [file ...]`.
//
// Lives outside src/ so the engine stays free of Node types. This is the only
// place in the package allowed to touch the filesystem or process.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  hasJobs,
  parseScenario,
  reportHeader,
  reportRow,
  runScenario,
} from "../src/index";

async function main(argv: readonly string[]): Promise<number> {
  if (argv.length === 0) {
    console.error(
      "Usage: pnpm --filter @uptown/sim scenario <scenario.json> [more.json ...]",
    );
    return 1;
  }

  // pnpm runs package scripts from the package directory; resolve each path
  // against the directory the user invoked pnpm from.
  const cwd = process.env["INIT_CWD"] ?? process.cwd();
  // Load every file first, so a typo in the last fails before any run prints.
  const scenarios = [];
  for (const file of argv) {
    const path = resolve(cwd, file);
    try {
      scenarios.push(parseScenario(JSON.parse(await readFile(path, "utf8"))));
    } catch (error) {
      console.error(
        `Cannot load ${path}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return 1;
    }
  }

  // Several files print one after another, e.g. a before and an after run.
  scenarios.forEach((scenario, i) => {
    if (i > 0) console.log();
    console.log(`${scenario.name} (${scenario.durationSeconds} s simulated)`);
    if (scenario.description !== "") console.log(scenario.description);
    console.log();
    console.log(reportHeader(scenario.topology));
    const jobs = hasJobs(scenario.topology);
    runScenario(scenario, (snapshot) => console.log(reportRow(snapshot, jobs)));
  });
  return 0;
}

// Piping into `head` closes stdout early; stop quietly instead of crashing.
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});

process.exitCode = await main(process.argv.slice(2));
