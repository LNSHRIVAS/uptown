// Every scenario in packages/content/scenarios, bundled into the worker. A
// new file there shows up in the picker by itself.

/** Scenario JSON by id (file name without .json), not yet parsed. */
export const bundledScenarios: Readonly<Record<string, unknown>> =
  Object.fromEntries(
    Object.entries(
      import.meta.glob<unknown>("../../../content/scenarios/*.json", {
        eager: true,
        import: "default",
      }),
    ).map(([path, json]) => [
      path.slice(path.lastIndexOf("/") + 1, -".json".length),
      json,
    ]),
  );
