// Headless scenario runner: `pnpm --filter @uptown/sim scenario <file>`.
//
// Lives outside src/ so the engine stays free of Node types. This is the only
// place in the package allowed to touch the filesystem or process.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

async function main(argv: readonly string[]): Promise<number> {
  const file = argv[0];
  if (file === undefined) {
    console.error("Usage: pnpm --filter @uptown/sim scenario <scenario.json>");
    return 1;
  }

  // pnpm runs package scripts from the package directory; resolve the path
  // against the directory the user invoked pnpm from.
  const path = resolve(process.env["INIT_CWD"] ?? process.cwd(), file);
  const scenario: unknown = JSON.parse(await readFile(path, "utf8"));

  console.log(`Loaded scenario ${path} (${typeof scenario}).`);
  console.error("The simulation engine is not implemented yet (Milestone 1).");
  return 1;
}

process.exitCode = await main(process.argv.slice(2));
