// The town view's look in one place: palette, sizes, timings and the
// knobs of the snapshot → town mappings (town/townVisuals.ts). An art pass
// changes this file. Distances are world units (one Kenney tile is 1),
// timings wall-clock ms unless named otherwise.
//
// Palette: cream, sage, terracotta and sky blue. Red stays for problems
// (the data center's roof light, the storm cloud's bolt is yellow, not red).

export const palette = {
  cream: "#f6eedb",
  creamDeep: "#ead9b8",
  sage: "#9cb994",
  sageDeep: "#6f9470",
  terracotta: "#d27f5a",
  terracottaDeep: "#b4643f",
  sky: "#a9d3ea",
  skyDeep: "#6fa9cc",
  slate: "#5f6f78",
  ink: "#2b3a31",
  white: "#fffdf6",
  wood: "#a87a55",
  problem: "#e5412f",
} as const;

export const townTheme = {
  palette,
  /** The sky behind the diorama, top to bottom (a CSS gradient under the canvas). */
  sky: { top: "#cfe6f3", bottom: "#f6eedb" },
  /** The cream plinth the district sits on, like a model on a table. */
  plinth: {
    color: palette.creamDeep,
    side: "#d9c39b",
    depth: 0.45,
    margin: 0.35,
    // At most half the depth, or RoundedBox bulges over the tiles.
    radius: 0.12,
  },
  lighting: {
    /** Hemisphere: sky colour, ground colour, intensity. */
    sky: "#e8f3ff",
    ground: "#e6d6b4",
    ambient: 1.25,
    /** A low, warm afternoon sun from the south-west. */
    sun: 2.4,
    sunColor: "#ffe8c4",
    sunOffset: [-7, 9, 5],
    shadowMapSize: 2048,
    shadowMapSizeLow: 1024,
  },
  camera: {
    /** Direction from the target to the camera (normalised in code). */
    direction: [1, 1.05, 1.15],
    distance: 40,
    /** Pixels kept clear round the district when fitting it to the view. */
    fitPaddingPx: 28,
    /**
     * The opening frame: the story's two places, the bakery (with its
     * crowd and the plaza) and the data center, as a box of tiles (i0, j0)
     * to (i1, j1) fitted to the canvas. Zooming out shows the whole town.
     */
    focus: { i0: 6.2, j0: 0.8, i1: 11.9, j1: 8.4 },
    minZoomFactor: 0.7,
    maxZoomFactor: 3.5,
    /** The zoom into the data center: how long, and how much closer. */
    enterMs: 1400,
    leaveMs: 1100,
    enterZoomFactor: 4.2,
    /** Share of the zoom (0–1) at which the roof starts lifting, and how high. */
    roofLiftFrom: 0.35,
    roofLift: 2.2,
    /** The data center view fades in over the last part of the zoom. */
    fadeMs: 380,
  },
  /**
   * Kenney's colormap, warmed towards the palette: each texel is pulled
   * towards its own grey by `desaturate`, multiplied by `tint` and lifted
   * towards cream by `lift` (so the asphalt and the grass read softer).
   */
  kenneyGrade: {
    desaturate: 0.18,
    tint: "#fff7e8",
    lift: 0.07,
    liftColor: "#f6eedb",
  },
  /** The miniature look: blur above and below a band through the town's middle. */
  tiltShift: {
    /** Centre of the sharp band, 0 (bottom) to 1 (top of the screen). */
    focus: 0.48,
    /** Half height of the sharp band, share of the screen. */
    band: 0.2,
    /** Blur at the screen's top and bottom edges, pixels at 1× DPR. */
    maxBlurPx: 3.4,
  },
  citizens: {
    /** Walking speed, world units per wall second, and its spread (±share). */
    speed: 0.42,
    speedSpread: 0.22,
    /** The walk's bob: height and steps per second. */
    bobHeight: 0.024,
    stepsPerSecond: 3.2,
    /**
     * Body height and radius, and head radius, before each citizen's own
     * scale: big enough to read as people at the opening zoom (about the
     * height of a house's ground floor).
     */
    bodyHeight: 0.22,
    bodyRadius: 0.07,
    headRadius: 0.068,
    /** Sitting on a bench: the seat's height and the body's height then (share). */
    seatHeight: 0.075,
    sittingHeight: 0.62,
    /** Each citizen's own scale: body height, body width and head, ±share. */
    heightSpread: 0.18,
    widthSpread: 0.15,
    headSpread: 0.15,
    /** Shares of citizens that wear a hat, and that carry a bag. */
    hatShare: 0.35,
    bagShare: 0.3,
    clothes: [
      "#d27f5a", // terracotta
      "#6f9470", // sage
      "#6fa9cc", // sky
      "#e3b85c", // mustard
      "#8f7bb3", // lavender
      "#5f6f78", // slate
      "#c98b9a", // dusty rose
    ],
    skins: ["#f1c9a5", "#e0ac85", "#c68a62", "#9c6a48", "#f5d9bf"],
    hats: ["#f6eedb", "#a87a55", "#6f9470", "#2b3a31"],
    bags: ["#a87a55", "#f6eedb", "#6fa9cc"],
    /** Most citizens drawn at once (walkers and the crowd), by quality. */
    max: { high: 90, low: 36 },
    /** Sidewalk offset from a road tile's centre line. */
    sidewalk: 0.39,
    /** How far a citizen stands from a door when it walks in or out. */
    doorstep: 0.42,
  },
  /**
   * Offered req/s → citizens setting out per wall second: a visual sample,
   * log2(1 + req/s) × perDoubling, capped. 15 req/s → ~1/s, 35 → ~1.3/s.
   */
  walkers: { perDoubling: 0.25, maxPerSecond: 2.5, lowQualityShare: 0.45 },
  /**
   * The crowd outside a service's building: the citizens waiting there,
   * ≈ arrival rate × mean response (Little's law, L = λW). The first
   * `inside` of them are inside the shop being served; the rest stand
   * outside, log-scaled (log2(1 + outside) × perDoubling) and capped.
   */
  crowd: {
    inside: 6,
    perDoubling: 2.6,
    max: { high: 22, low: 12 },
    /** Spacing in the line along the sidewalk, and the line's length (slots). */
    spacing: 0.21,
    lineSlots: 8,
    /** Then a loose cluster on the plaza: columns and spacing. */
    clusterColumns: 5,
    clusterSpacing: 0.24,
    /** Idle sway while waiting: radians and period. */
    swayAngle: 0.08,
    swayMs: 2400,
  },
  /**
   * Latency → the share of the crowd with a "loading" bubble over their
   * heads: smoothstep from okMs to slowMs on p50, and on p99 at half
   * weight from okMs × 2 to slowMs × 2 (a slow tail alone shows a few).
   */
  /**
   * At most `maxShare` of the crowd shows a bubble even when very slow, so
   * the crowd reads as people, not a white blob.
   */
  loading: {
    okMs: 400,
    slowMs: 2500,
    maxShare: 0.28,
    bubbleSize: 0.13,
    dotsMs: 1200,
  },
  /** Outcomes as citizens leave: hearts when fast, a check when slow, a cloud on errors. */
  outcomes: {
    /** p99 (ms) under which a success earns a heart rather than a check. */
    heartUnderMs: 800,
    iconSize: 0.18,
    iconLifeMs: 1600,
    iconRise: 0.22,
    cloudSize: 0.22,
    /** A storm cloud stays over a citizen who gave up for this long. */
    cloudLifeMs: 3200,
  },
  /**
   * The code-built cottage parts (cottages.ts), now only the bakery: sizes
   * in world units.
   */
  cottages: {
    /** The bakery: the town's landmark, two tiles wide, with a shop window. */
    bakery: {
      walls: palette.cream,
      roof: palette.terracotta,
      width: 1.5,
      depth: 0.66,
      wall: 0.62,
      roofHeight: 0.4,
      chimney: true,
    },
    /** The roof's overhang past the walls, each side. */
    overhang: 0.05,
    door: palette.wood,
    window: "#ffe2a8",
    windowGlow: 0.35,
    chimney: "#b4643f",
    /** How far back from the tile's front the walls stand (front yard). */
    setback: 0.02,
  },
  /**
   * The bakery's dressing: an awning, a board over it and a sign hanging
   * from a bracket at the corner, both with a loaf, and a warm window.
   */
  bakery: {
    awning: [palette.cream, palette.terracotta],
    sign: palette.white,
    signEdge: palette.wood,
    bread: "#d9a35b",
    breadDeep: "#b4783a",
    window: "#ffd99a",
    /** The hanging sign's size (a square board) and how far it sticks out. */
    hangingSign: 0.34,
    bracket: 0.3,
  },
  /** The data center: a cozy building in code, its windows lit by load. */
  dataCenter: {
    walls: palette.sage,
    trim: palette.cream,
    roof: palette.slate,
    // The data center view's own floor colour, so zooming in lands on the same floor.
    floor: "#eef4ea",
    rack: "#6f9fd8",
    /** Window light at idle and at full load (emissive intensity). */
    windowIdle: 0.25,
    windowFull: 1.6,
    /**
     * The red beacon, only while a node inside is overloaded: a lamp on a
     * mast and a soft glow round it, big enough to see across town.
     */
    roofLightRadius: 0.13,
    roofLightMast: 0.32,
    roofLightColor: palette.problem,
    /** The glow's diameter (world units) at the bottom and top of a pulse. */
    roofGlowMin: 1.1,
    roofGlowMax: 2.0,
    roofGlowOpacity: 0.85,
    roofPulseMs: 900,
  },
  /**
   * The houses: Kenney City Kit Suburban models (only gabled ones that fit
   * a cottage town), recoloured into the palette (town/colormap.ts): cream
   * walls, warm trim and one roof colour per style.
   */
  houses: {
    /** The models, with each one's door offset along x (model units, before scale). */
    models: {
      "building-type-a": 0,
      "building-type-c": 0,
      "building-type-e": 0,
      "building-type-g": -0.45,
      "building-type-h": 0,
      "building-type-i": 0,
      "building-type-k": 0.22,
    } as Record<string, number>,
    /** Model units → world: a 1.3 × 1 house on 0.7 × 0.55 of its tile. */
    scale: 0.54,
    /** Its back stands this far in from the tile's back edge. */
    setback: 0.08,
    styles: [
      { walls: palette.cream, roof: palette.terracotta },
      { walls: "#f3e3c3", roof: palette.sageDeep },
      { walls: palette.white, roof: palette.skyDeep },
      { walls: "#efd9bd", roof: palette.slate },
      { walls: palette.cream, roof: palette.terracottaDeep },
    ],
    trim: "#8b7d6e",
    wood: palette.wood,
    foliage: palette.sageDeep,
  },
  /** Small things round the houses and on the plaza. */
  props: {
    mailbox: {
      post: palette.wood,
      box: palette.skyDeep,
      flag: palette.terracotta,
    },
    bench: { seat: palette.wood, legs: palette.slate },
    /** Picket fence segments either side of each front path (model scale). */
    fenceScale: 0.62,
    /** Tree models (Nature Kit and Suburban) and their scale range. */
    trees: [
      "tree_oak",
      "tree_default",
      "tree_cone",
      "tree_tall",
      "tree_fat",
      "tree_detailed",
      "tree_small",
      "tree-large",
      "tree_oak_fall",
      "tree_default_fall",
    ],
    /** The autumn trees are accents: at most this share. */
    fallShare: 0.12,
    treeScale: [0.32, 0.46] as const,
    flowers: [
      "flower_redA",
      "flower_yellowA",
      "flower_purpleA",
      "flower_redB",
      "flower_yellowB",
    ],
    bushes: ["plant_bush", "plant_bushLarge", "plant_bushSmall"],
    rocks: ["rock_smallA", "rock_smallFlatA"],
  },
} as const;

export type TownTheme = typeof townTheme;
export type Quality = "high" | "low";
