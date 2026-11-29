# Content data

JSON files for component specs, services, levels and events go here.

Every numeric default is stored as `{ "value": <number>, "source": "<URL or short citation>" }`
(see the `Sourced` type in `src/index.ts`). A number without a source is a bug.

- `sim.json`: engine defaults (tick rate, hours per billing month).
- `components/<id>.json`: one component kind's defaults (`ComponentDefaults` in `src/index.ts`).
