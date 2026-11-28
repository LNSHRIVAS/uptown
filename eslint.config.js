// @ts-check
import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";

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
);
