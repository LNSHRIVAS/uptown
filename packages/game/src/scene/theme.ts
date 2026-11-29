// The data center view's look in one place: palette, sizes and timings.
// An art pass changes this file; the layout and the scene read from it.
// Distances are world units (about a metre), timings wall-clock ms.

/** How a component's instances sit next to each other. */
export type Stacking = "side" | "up";

/** The silhouettes the scene knows how to build (see scene/NodeBlock.tsx). */
export type Silhouette =
  | "rack" // a tall server cabinet
  | "router" // a wide low slab with a dish on top
  | "puck" // a short hexagonal prism
  | "drum" // a squat cylinder, the classic database
  | "dome" // a half sphere on a plinth, an edge location
  | "conveyor"; // a long low belt with parcels on it

export interface KindStyle {
  readonly silhouette: Silhouette;
  /** Main body colour. */
  readonly color: string;
  /** Trim and details: lights, rims, parcels. */
  readonly accent: string;
  /** One instance's footprint and height: [width along x, height, depth along z]. */
  readonly unit: readonly [number, number, number];
  readonly stacking: Stacking;
  /** Space between two instances. */
  readonly gap: number;
}

const kinds = {
  server: {
    silhouette: "rack",
    color: "#6f9fd8",
    accent: "#d9ecff",
    unit: [0.8, 1.25, 0.55],
    stacking: "side",
    gap: 0.14,
  },
  "load-balancer": {
    silhouette: "router",
    color: "#f2a65a",
    accent: "#fff1dc",
    unit: [1.3, 0.38, 0.9],
    stacking: "side",
    gap: 0.16,
  },
  cache: {
    silhouette: "puck",
    color: "#2f9e9a",
    accent: "#d6f3f1",
    unit: [1.0, 0.32, 1.0],
    stacking: "up",
    gap: 0.06,
  },
  database: {
    silhouette: "drum",
    color: "#7cbf8e",
    accent: "#e4f6e8",
    unit: [1.15, 0.42, 1.15],
    stacking: "up",
    gap: 0.05,
  },
  cdn: {
    silhouette: "dome",
    color: "#a98bd6",
    accent: "#efe6ff",
    unit: [0.9, 0.85, 0.9],
    stacking: "side",
    gap: 0.14,
  },
  queue: {
    silhouette: "conveyor",
    color: "#e8c55a",
    accent: "#8c6d3a",
    unit: [1.7, 0.36, 0.7],
    stacking: "up",
    gap: 0.06,
  },
} as const satisfies Record<string, KindStyle>;

export const theme = {
  colors: {
    background: "#dfeee6",
    ground: "#eef4ea",
    gridCell: "#d9e3d4",
    gridSection: "#c3d3bf",
    /** A down node's body, whatever its kind. */
    down: "#a7aaa6",
    downAccent: "#c9cbc7",
    labelText: "#2b3a31",
    labelBackground: "rgba(255, 253, 246, 0.92)",
    labelBorder: "#d8d2c2",
    badgeText: "#ffffff",
    badgeBackground: "#3b5a4a",
    offText: "#ffffff",
    offBackground: "#c2493d",
    cableSync: "#4c5f66",
    cableAsync: "#d98a2b",
    sunlight: "#fff6e5",
    skylight: "#e7f0ff",
  },
  kinds,
  /** For a component id the theme does not know. */
  fallbackKind: {
    silhouette: "rack",
    color: "#b5b0a5",
    accent: "#f1eee6",
    unit: [0.8, 0.8, 0.8],
    stacking: "side",
    gap: 0.14,
  } as KindStyle,
  layout: {
    /**
     * One step of a scenario "position", in floor grid cells: a column
     * (downstream) is `flow` cells along one floor diagonal, a row is
     * `row` cells along the other, so nodes sit on grid corners and the
     * flow runs straight across the screen.
     */
    cell: { flow: 4, row: 3 },
    /** Instances drawn before the rest collapse into a "×N" badge. */
    maxUnitsShown: 4,
    /** Floor beyond the outermost nodes, in world units (it runs off screen). */
    groundMargin: 14,
    /** Rounding radius of the blocks. */
    cornerRadius: 0.08,
  },
  cable: {
    /** Height above the ground the cables run at. */
    height: 0.06,
    /** Screen pixels. */
    widthSync: 3,
    widthAsync: 2.5,
    dashSize: 0.35,
    gapSize: 0.25,
    /** Space between two cables joining the same pair of nodes. */
    parallelGap: 0.3,
  },
  label: {
    /** Height of the label above the top of the node's units. */
    lift: 0.45,
    fontPx: 12,
  },
  camera: {
    /** Distance from the target along the isometric direction. */
    distance: 60,
    /** Pixels per world unit. */
    minZoom: 12,
    maxZoom: 90,
    /** Pixels kept clear on every side when fitting the nodes to the view. */
    fitPaddingPx: 48,
    /** World units around each node centre the fit keeps in view (its blocks). */
    fitNodeRadius: 1.3,
    /** Height the fit allows for above the ground (tallest block + label). */
    fitHeight: 2.6,
    /** How far past the outermost nodes the view may be panned, world units. */
    panMargin: 3,
  },
  lighting: {
    ambient: 1.5,
    sun: 2.2,
    /** Where the sun shines from, relative to the centre of the floor. */
    sunOffset: [-10, 22, 14],
    /** Shadow map size, pixels. */
    shadowMapSize: 2048,
  },
  grid: {
    cellSize: 1,
    sectionSize: 5,
    cellThickness: 0.6,
    sectionThickness: 1,
  },
  /** A ghost unit (a node with no instances): how see-through it is. */
  ghostOpacity: 0.3,
  timings: {
    /** A node greying out when it goes down, or colouring back in. */
    downFadeMs: 350,
  },
} as const;

export type Theme = typeof theme;

/** A component kind's style, or the fallback for an unknown kind. */
export function kindStyle(kind: string, t: Theme = theme): KindStyle {
  return (
    (t.kinds as Readonly<Record<string, KindStyle>>)[kind] ?? t.fallbackKind
  );
}
