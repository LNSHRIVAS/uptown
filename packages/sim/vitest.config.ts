import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    // The engine is built in Milestone 1; until then there are no tests to run.
    passWithNoTests: true,
  },
});
