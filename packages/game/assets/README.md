# Town assets

The 3D models the town is built from: Kenney's CC0 kits, one folder per
kit, each with the kit's `LICENSE.txt`. Only the models the town uses are
committed; `pnpm --filter @uptown/game assets` merges every `.glb` in these
folders into `public/models/town.glb` (deduplicated, pruned and meshopt
compressed, budget 3 MB) and the game loads each model by its file name.

| Folder                      | Kit                                                                              | What the town uses                                                              |
| --------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `kenney-city-builder/`      | [Starter Kit City Builder](https://github.com/KenneyNL/Starter-Kit-City-Builder) | ground tiles: grass, pavement, the fountain, streets with lamp posts            |
| `kenney-city-kit-suburban/` | [City Kit Suburban 2.0](https://www.kenney.nl/assets/city-kit-suburban)          | 7 house types, fence, stone path, planter, 2 trees, and `Textures/colormap.png` |
| `kenney-nature-kit/`        | [Nature Kit 2.1](https://www.kenney.nl/assets/nature-kit)                        | trees, flowers, bushes, rocks, pots                                             |

All three are CC0 1.0 (public domain); see `/CREDITS.md`.

## Adding more models

The full kits are not in git. Keep their zips in `packages/game/assets/kenney/`
(ignored by `.gitignore`), for example:

```
packages/game/assets/kenney/kenney_city-kit-suburban_20.zip
packages/game/assets/kenney/kenney_nature-kit.zip
```

To use another model:

1. Find it in the zip: City Kit Suburban's are in `Models/GLB format/`
   (they share `Models/GLB format/Textures/colormap.png`, already
   committed), Nature Kit's in `Models/GLTF format/` (`.glb`, no textures).
   Each kit's `Previews/` or `Isometric/` folder shows what each one is.
2. Copy only that `.glb` into the kit's folder here, keeping its name.
   File names must be unique across the kits (the build checks).
   For example:
   `unzip -j kenney/kenney_nature-kit.zip "Models/GLTF format/tree_pineRoundA.glb" -d kenney-nature-kit/`
3. Run `pnpm --filter @uptown/game assets` and commit the `.glb` with the
   rebuilt `public/models/town.glb`.
4. Place it in code by its name (`town/townProps.ts` for props,
   `town/townLayout.ts` for houses), and add it to the kit's line in
   `/CREDITS.md`.

A new kit gets its own `kenney-<kit>/` folder with its `LICENSE.txt`, an
entry in `scripts/build-assets.mjs`'s list and in `/CREDITS.md`.

Suburban houses are bright green, orange or blue out of the box;
`src/scene/town/colormap.ts` repaints their colormap swatches into the
town's palette per house style. A new house type that uses other swatches
may need a line there.
