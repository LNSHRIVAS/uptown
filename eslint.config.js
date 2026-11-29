// @ts-check
import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

// Imports that reach into the engine's files instead of its public entry.
const simInternals = {
  group: ["@uptown/sim/*", "**/sim/src", "**/sim/src/**", "**/packages/sim/**"],
  message:
    "Import @uptown/sim's public entry, never its files: the engine's internals are not the game's API.",
};

export default defineConfig(
  { ignores: ["**/node_modules/", "**/dist/", "**/coverage/"] },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    // Hard rules from CLAUDE.md for the simulation engine.
    files: ["packages/sim/src/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "react",
                "react-*",
                "react/*",
                "three",
                "three/*",
                "@react-three/*",
                "zustand",
                "zustand/*",
                "comlink",
                "node:*",
              ],
              message:
                "packages/sim must stay pure: no rendering, DOM, UI or Node imports.",
            },
          ],
        },
      ],
      "no-restricted-properties": [
        "error",
        {
          object: "Math",
          property: "random",
          message: "Use the seeded RNG; Math.random() breaks determinism.",
        },
      ],
    },
  },
  {
    files: ["packages/game/**/*.{ts,tsx}"],
    ...reactHooks.configs.flat.recommended,
  },
  {
    // CLAUDE.md principle 1: the main thread only renders snapshots. It
    // reaches the simulation through worker-api.ts (the worker's API and
    // message types); from @uptown/sim it may import types only.
    files: ["packages/game/src/**/*.{ts,tsx}"],
    ignores: ["packages/game/src/sim-worker/**"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@uptown/sim",
              allowTypeImports: true,
              message:
                "The main thread never runs the simulation: import types only (import type), and call the worker through worker-api.ts.",
            },
            {
              name: "@uptown/content",
              message:
                "The worker loads content; the main thread gets what it needs from frames.",
            },
          ],
          patterns: [
            simInternals,
            {
              group: ["**/sim-worker", "**/sim-worker/**"],
              message:
                "sim-worker/ runs inside the Web Worker: talk to it through worker-api.ts.",
            },
          ],
        },
      ],
    },
  },
  {
    // The worker runs the simulation: it may import @uptown/sim's public
    // entry, but not its internals, and nothing that needs a DOM.
    files: ["packages/game/src/sim-worker/**/*.ts"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          patterns: [
            simInternals,
            {
              group: [
                "react",
                "react-*",
                "react/*",
                "three",
                "three/*",
                "@react-three/*",
                "zustand",
                "zustand/*",
              ],
              message: "The sim worker has no DOM: no rendering or UI imports.",
            },
          ],
        },
      ],
    },
  },
);
