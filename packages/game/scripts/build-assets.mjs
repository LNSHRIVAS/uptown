/* global process */
// Builds the town's model file from the committed source packs:
// assets/kenney-*/*.glb (the models the town uses, from three Kenney kits,
// see assets/README.md) -> public/models/town.glb, one file with a scene
// per model (named after its source file; names are unique across the
// kits), each kit's models sharing its colormap, deduplicated, pruned and
// meshopt-compressed (three's GLTFLoader decodes
// it with the MeshoptDecoder that ships in three/examples).
// Run with `pnpm --filter @uptown/game assets`.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const kits = [
  "kenney-city-builder",
  "kenney-city-kit-suburban",
  "kenney-nature-kit",
].map((k) => join(root, "assets", k));
const out = join(root, "public", "models", "town.glb");
const cli = join(root, "node_modules", ".bin", "gltf-transform");
// The budget for this slice's models (bytes); fail loudly past it.
const budget = 3_000_000;

const inputs = kits.flatMap((src) =>
  readdirSync(src)
    .filter((f) => f.endsWith(".glb"))
    .sort()
    .map((f) => join(src, f)),
);
const names = inputs.map((f) => f.split("/").at(-1));
const twice = names.filter((n, k) => names.indexOf(n) !== k);
if (twice.length > 0) throw new Error(`Model names used twice: ${twice}`);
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
