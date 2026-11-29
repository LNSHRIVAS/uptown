# Credits

Uptown's own code is [MIT](LICENSE). The third-party art it ships is listed
here, each pack with its license file committed beside it.

## 3D models

- **Kenney — Starter Kit City Builder** (3D models), by Kenney
  ([kenney.nl](https://www.kenney.nl)), from
  [KenneyNL/Starter-Kit-City-Builder](https://github.com/KenneyNL/Starter-Kit-City-Builder).
  License: [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)
  ([`packages/game/assets/kenney-city-builder/LICENSE.txt`](packages/game/assets/kenney-city-builder/LICENSE.txt)).
  Used: grass, pavement, the fountain, streets and lamp posts (the
  town's ground). The sources are in `packages/game/assets/`; `pnpm --filter
@uptown/game assets` builds `public/models/town.glb` from them with
  [glTF Transform](https://gltf-transform.dev) (merge, dedup, prune, meshopt).

- **Kenney — City Kit Suburban** (2.0), by Kenney
  ([kenney.nl](https://www.kenney.nl/assets/city-kit-suburban)).
  License: [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)
  ([`packages/game/assets/kenney-city-kit-suburban/LICENSE.txt`](packages/game/assets/kenney-city-kit-suburban/LICENSE.txt)).
  Used: seven house types (`building-type-a, c, e, g, h, i, k`), repainted
  into the town's palette at load (`town/colormap.ts`), the picket fence,
  stone paths, the planter and two trees, with the kit's colormap.
- **Kenney — Nature Kit** (2.1), by Kenney
  ([kenney.nl](https://www.kenney.nl/assets/nature-kit)).
  License: [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)
  ([`packages/game/assets/kenney-nature-kit/LICENSE.txt`](packages/game/assets/kenney-nature-kit/LICENSE.txt)).
  Used: trees (oak, default, cone, tall, fat, detailed, small, two in
  autumn colours), flowers, bushes, rocks and flower pots.

Only the models the town uses are committed, to keep the repository light.
The full kits stay as zips outside git (`packages/game/assets/kenney/` is
ignored); [`packages/game/assets/README.md`](packages/game/assets/README.md)
says how to add more models from them.

## Made in code

The bakery, the data center building and its room, the benches, the
mailboxes, the citizens and the icons over their heads (and the bakery's
bread sign) are built in code (`packages/game/src/scene/town/`) in the
town's palette; they use no third-party art.
