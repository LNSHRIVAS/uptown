// The import boundary between the page and the simulation (eslint.config.js):
// the main thread imports sim types only and reaches the worker through
// worker-api.ts; nothing imports the engine's internals.
import { ESLint } from "eslint";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const eslint = new ESLint({ cwd: root });

async function errors(file: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, {
    filePath: `${root}/packages/game/src/${file}`,
  });
  return result!.messages
    .filter((m) => m.ruleId === "@typescript-eslint/no-restricted-imports")
    .map((m) => m.message);
}

describe("main-thread code", () => {
  it("may import sim types and the worker API", async () => {
    expect(
      await errors(
        "ui/Example.tsx",
        'import type { Snapshot } from "@uptown/sim";\nimport { SPEEDS } from "../worker-api";\nexport const x: Snapshot | null = null;\nexport const y = SPEEDS;\n',
      ),
    ).toEqual([]);
  });

  it("may not import sim values, content, or the worker's modules", async () => {
    for (const code of [
      'import { step } from "@uptown/sim";\nexport const x = step;\n',
      'import { componentDefaults } from "@uptown/content";\nexport const x = componentDefaults;\n',
      'import { createController } from "../sim-worker/controller";\nexport const x = createController;\n',
    ]) {
      expect(await errors("ui/Example.tsx", code)).toHaveLength(1);
    }
  });

  it("may not import the engine's internals, not even types", async () => {
    for (const from of ["@uptown/sim/src/engine", "../../../sim/src/engine"]) {
      expect(
        await errors(
          "ui/Example.tsx",
          `import type { Sim } from "${from}";\nexport type X = Sim;\n`,
        ),
      ).toHaveLength(1);
    }
  });
});

describe("worker code", () => {
  it("may import the sim's public entry, but not its internals or UI", async () => {
    expect(
      await errors(
        "sim-worker/example.ts",
        'import { step } from "@uptown/sim";\nexport const x = step;\n',
      ),
    ).toEqual([]);
    expect(
      await errors(
        "sim-worker/example.ts",
        'import { step } from "@uptown/sim/src/engine";\nexport const x = step;\n',
      ),
    ).toHaveLength(1);
    expect(
      await errors(
        "sim-worker/example.ts",
        'import { create } from "zustand";\nexport const x = create;\n',
      ),
    ).toHaveLength(1);
  });
});
