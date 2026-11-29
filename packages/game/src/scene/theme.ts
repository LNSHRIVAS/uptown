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
    /** The room's floor (also the town building's floor, so the zoom lands on it). */
    ground: "#eef4ea",
    gridCell: "#d9e3d4",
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
    ageBackground: "#f6e7c4",
    tooltipBackground: "rgba(32, 44, 38, 0.94)",
    tooltipText: "#f4f1e8",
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
     * One step of a scenario "position", in floor tiles: a column
     * (downstream) is `flow` tiles along one side of the floor, a row is
     * `row` tiles along the other, so nodes sit on tile corners.
     */
    cell: { flow: 4, row: 3 },
    /** Instances drawn before the rest collapse into a "×N" badge. */
    maxUnitsShown: 4,
    /** The room's floor beyond the outermost nodes, in world units. */
    groundMargin: 1.0,
    /** The smallest floor, in tiles along u and v (even numbers). */
    minFloorTiles: { u: 10, v: 8 },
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
    /**
     * Direction from the target to the camera (normalised in code): the
     * town's (townTheme.camera.direction), so the room is seen at the
     * town's angle, a diorama seen from a corner.
     */
    direction: [1, 1.05, 1.15] as const,
    /** Distance from the target along the view direction. */
    distance: 60,
    /** Pixels per world unit. */
    minZoom: 12,
    maxZoom: 90,
    /** Pixels kept clear on every side when fitting the nodes to the view. */
    fitPaddingPx: 36,
    /** World units around each node centre the fit keeps in view (its blocks). */
    fitNodeRadius: 1.3,
    /** Height the fit allows for above the ground (tallest block + label). */
    fitHeight: 2.6,
    /** How far past the outermost nodes the view may be panned, world units. */
    panMargin: 6,
  },
  /**
   * The data center as a room inside the town's building: the floor on a
   * low plinth, low walls along the back and the sides (the front is cut
   * away, like a doll's house), warm lamps over it, and the town showing
   * round it, softly blurred and dimmed (style.css .dc-layer).
   */
  room: {
    /**
     * The floor's tiles: a warm checker of two creams, each tile a little
     * lighter or darker (a fixed hash, up to tileJitter), with grout
     * showing between them (tileGap of each tile, world units).
     */
    tileA: "#f4ecdc",
    tileB: "#ebdfc6",
    grout: "#d3c09c",
    tileGap: 0.05,
    tileThickness: 0.03,
    tileJitter: 0.035,
    plinth: 0.3,
    plinthColor: "#d9c39b",
    wallHeight: 0.8,
    wallThickness: 0.22,
    wall: "#f3e3c3",
    wallTop: "#fffaf0",
    skirting: "#b4643f",
    /** Warm lamps: colour, intensity and height above the floor; one per this many world units of floor. */
    lamp: "#ffd4a0",
    lampIntensity: 0.6,
    lampHeight: 6,
    lampSpacing: 9,
    /** The hemisphere's ground colour inside: a warm bounce off the floor. */
    bounce: "#f2d9b0",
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
    /**
     * One floor tile, world units. The tiles run along the plan's axes, as
     * the cables do: a column step is layout.cell.flow tiles and a row
     * step layout.cell.row tiles, so nodes sit on tile corners and cables
     * lie along tile edges.
     */
    cellSize: 1.4,
    cellThickness: 0.6,
  },
  /** A ghost unit (a node with no instances): how see-through it is. */
  ghostOpacity: 0.3,
  timings: {
    /** A node greying out when it goes down, or colouring back in. */
    downFadeMs: 350,
    /**
     * Longest wall time the render interpolates over between two frames.
     * Frames come every ~100 ms at 1× (10 ticks per simulated second);
     * after a longer gap (a pause, a step) the newest one shows as it is.
     */
    maxInterpolationMs: 400,
    /** The HUD's numbers roll to a new value with this time constant. */
    hudRollMs: 220,
  },
  /**
   * Utilization → heat: the glow under a block and the light in its
   * windows, from calm (idle) to warm (busy) to hot (near saturation).
   * Past 100% the node is "overloaded": its roof light pulses red.
   */
  heat: {
    /**
     * Colour stops by utilization, 0 to 1. The last stop is the red: by
     * ~85% a queue's wait climbs steeply (Sakasegawa's Wq grows as
     * ρ^√(2(c+1)) / (1 − ρ)), so a node there is already hot.
     */
    stops: [
      [0, "#9fd8c6"],
      [0.5, "#ffd97a"],
      [0.7, "#ff9a3c"],
      [0.85, "#e5412f"],
    ],
    /** Window light (accent emissive intensity) at idle and at 100%. */
    windowIdle: 0.05,
    windowFull: 0.9,
    /** Glow disc opacity at idle and at 100%, and its radius past the block. */
    glowIdle: 0.12,
    glowFull: 0.95,
    glowRadius: 1.25,
    /** Roof light: radius above the top unit, pulse period and colour. */
    roofRadius: 0.13,
    roofPulseMs: 900,
    roofColor: "#ff3b2f",
  },
  /** Queue depth → a line of small figures in front of the block. */
  crowd: {
    /** Most figures shown; the real number is in the tooltip. */
    max: 12,
    /**
     * Figures per doubling of the queue: log2(1 + depth) × this, so a
     * full app server queue (~500) reaches the cap.
     */
    perDoubling: 1.35,
    /** Plan distance from the node centre to the first figure, and between figures. */
    start: 0.95,
    spacing: 0.24,
    /** Sideways (plan v) from the node's row, so the line stands beside the cable. */
    side: -0.42,
    /** Body height and radius; head radius. */
    height: 0.24,
    radius: 0.055,
    head: 0.06,
    colors: ["#5a7d9a", "#c98b5e", "#7a9a5a", "#a86b8f", "#d0a94f"],
  },
  /** Traffic along the cables: glowing packets, parcels for jobs, ghosts for wasted work. */
  traffic: {
    /** All packets on screen at most, every class and cable together. */
    maxPackets: 300,
    /** Packets on one cable for one class at most. */
    perCable: 16,
    /** Packets per doubling of the rate: log2(1 + req/s) × this. */
    perDoubling: 1.5,
    /**
     * Speed, world units per second, from the callee's response time R:
     * fast / (1 + log10(max(1, R ms))), at least minSpeed. A 1 ms hop
     * runs at `fast`, a 1 s hop at a quarter of it.
     */
    fast: 3.2,
    minSpeed: 0.45,
    packetRadius: 0.085,
    /** The soft halo around a live packet: its radius and opacity. */
    haloRadius: 0.24,
    haloOpacity: 0.45,
    parcelSize: 0.16,
    /** Height above the cable. */
    lift: 0.1,
    packetColor: "#7fe0ff",
    parcelColor: "#d9a35b",
    ghostColor: "#c4c9cc",
    ghostOpacity: 0.55,
  },
  /** Errors → red puffs rising off the node. */
  puffs: {
    max: 10,
    perDoubling: 1.6,
    lifeMs: 1400,
    /** How far they drift out and up over their life. */
    drift: 0.7,
    rise: 1.1,
    size: 0.16,
    color: "#ef5a4b",
    opacity: 0.75,
  },
  /** The ring on the floor round the node the engineer panel shows. */
  selection: {
    color: "#2f7d5a",
    /** Gap between one unit's footprint (its half diagonal) and the ring. */
    gap: 0.3,
    width: 0.09,
    opacity: 0.9,
    /** Pointer travel, px, past which a press is a pan, not a click. */
    clickSlopPx: 4,
  },
  /** Build mode: the selection, the ghost of a card being placed, the door. */
  build: {
    /** A selected cable (a selected piece has the selection ring). */
    selected: "#2f7d5a",
    /** The see-through block showing where a dragged card will stand. */
    ghostOpacity: 0.5,
    /** Invisible hit width round a cable, world units, so it is easy to click. */
    cableHitWidth: 0.45,
    door: {
      frame: "#b4643f",
      panel: "#7fa88a",
      knob: "#f2c14e",
      mat: "#c98f5e",
      width: 1.1,
      height: 1.5,
    },
  },
  /** The engineer panel's sparklines (ui/EngineerPanel.tsx). */
  sparkline: {
    width: 104,
    height: 26,
    strokeWidth: 1.5,
    colors: {
      utilization: "#d98a2b",
      latency: "#3f7fbf",
      errors: "#c2493d",
    },
    /** The dashed line at 100% busy on the utilization chart. */
    fullColor: "#b8b0a0",
  },
  /**
   * When the engineer panel's "what's happening here" line (ui/engineer.ts)
   * calls something busy, mostly waiting, or worth mentioning.
   */
  insight: {
    /** Utilization from which a node is "busy": where the heat turns red. */
    busy: 0.85,
    /** Share of a thread's time spent in sync calls (D / S_eff) to say it waits on them. */
    waitingShare: 0.5,
    /** Rates below this (req/s) are noise: the tooltip's "Failing" cut-off too. */
    minRate: 0.005,
    /** A broker's oldest message older than this, ms, is "piling up". */
    behindMs: 2_000,
  },
  /** A broker's backlog → parcels piled on shelves beside it. */
  shelves: {
    rows: 3,
    perRow: 8,
    /** Parcels per doubling of the backlog. */
    perDoubling: 2,
    /** Plan offset of the shelf from the node centre (beside the belt). */
    offsetV: 1.2,
    width: 1.6,
    depth: 0.32,
    rowHeight: 0.26,
    parcelSize: 0.15,
    color: "#b89a6a",
    parcelColor: "#d9a35b",
  },
} as const;

export type Theme = typeof theme;

/** A component kind's style, or the fallback for an unknown kind. */
export function kindStyle(kind: string, t: Theme = theme): KindStyle {
  return (
    (t.kinds as Readonly<Record<string, KindStyle>>)[kind] ?? t.fallbackKind
  );
}
