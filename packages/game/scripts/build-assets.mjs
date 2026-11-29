/* global process */
// Builds the town's model file from the committed source packs:
// assets/kenney-city-builder/*.glb -> public/models/town.glb, one file with
// a scene per model (named after its source file) that share one texture,
// deduplicated, pruned and meshopt-compressed (three's GLTFLoader decodes
// it with the MeshoptDecoder that ships in three/examples).
// Run with `pnpm --filter @uptown/game assets`.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const src = join(root, "assets", "kenney-city-builder");
const out = join(root, "public", "models", "town.glb");
const cli = join(root, "node_modules", ".bin", "gltf-transform");
// The budget for this slice's models (bytes); fail loudly past it.
const budget = 1_000_000;

const inputs = readdirSync(src)
  .filter((f) => f.endsWith(".glb"))
  .sort()
  .map((f) => join(src, f));
const tmp = mkdtempSync(join(tmpdir(), "uptown-assets-"));
const run = (...args) => execFileSync(cli, args, { stdio: "inherit" });
try {
  const merged = join(tmp, "merged.glb");
  const deduped = join(tmp, "deduped.glb");
  const pruned = join(tmp, "pruned.glb");
  run("merge", ...inputs, merged);
  run("dedup", merged, deduped);
  run("prune", deduped, pruned);
  run("meshopt", pruned, out, "--level", "medium");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
const size = statSync(out).size;
process.stdout.write(
  `${out}: ${(size / 1024).toFixed(1)} KB (budget ${budget / 1000} KB)\n`,
);
if (size > budget) {
  throw new Error(`town.glb is over its asset budget`);
}
