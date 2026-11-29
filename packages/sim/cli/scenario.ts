// Headless scenario runner: `pnpm --filter @uptown/sim scenario <file>`.
//
// Lives outside src/ so the engine stays free of Node types. This is the only
// place in the package allowed to touch the filesystem or process.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  parseScenario,
  reportHeader,
  reportRow,
  runScenario,
} from "../src/index";

async function main(argv: readonly string[]): Promise<number> {
  const file = argv[0];
  if (file === undefined) {
    console.error("Usage: pnpm --filter @uptown/sim scenario <scenario.json>");
    return 1;
  }

  // pnpm runs package scripts from the package directory; resolve the path
  // against the directory the user invoked pnpm from.
  const path = resolve(process.env["INIT_CWD"] ?? process.cwd(), file);
  let scenario;
  try {
    scenario = parseScenario(JSON.parse(await readFile(path, "utf8")));
  } catch (error) {
    console.error(
      `Cannot load ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 1;
  }

  console.log(`${scenario.name} (${scenario.durationSeconds} s simulated)`);
  if (scenario.description !== "") console.log(scenario.description);
  console.log();
  console.log(reportHeader(scenario.topology));
  runScenario(scenario, (snapshot) => console.log(reportRow(snapshot)));
  return 0;
}

// Piping into `head` closes stdout early; stop quietly instead of crashing.
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});

process.exitCode = await main(process.argv.slice(2));
