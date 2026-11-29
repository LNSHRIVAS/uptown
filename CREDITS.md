# Credits

Uptown's own code is [MIT](LICENSE). The third-party art it ships is listed
here, each pack with its license file committed beside it.

## 3D models

- **Kenney — Starter Kit City Builder** (3D models), by Kenney
  ([kenney.nl](https://www.kenney.nl)), from
  [KenneyNL/Starter-Kit-City-Builder](https://github.com/KenneyNL/Starter-Kit-City-Builder).
  License: [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)
  ([`packages/game/assets/kenney-city-builder/LICENSE.txt`](packages/game/assets/kenney-city-builder/LICENSE.txt)).
  Used: grass, trees, pavement, the fountain, streets and lamp posts (the
  town's ground). The sources are in `packages/game/assets/`; `pnpm --filter
@uptown/game assets` builds `public/models/town.glb` from them with
  [glTF Transform](https://gltf-transform.dev) (merge, dedup, prune, meshopt).

## Made in code

The cottages, the bakery, the data center building, the citizens and the
icons over their heads are built in code (`packages/game/src/scene/town/`)
in the town's palette; they use no third-party art.
