// Build mode's state (Zustand): the design being built with its undo/redo
// history, the drawer, the selection and a drag in progress. Every edit is
// a pure function (edits.ts) committed to the history and then sent to the
// worker, which checks it, runs it from tick 0 and answers with a report
// in plain words. The store computes nothing from the simulation.
import { create } from "zustand";
import { send, sim, useUi } from "../../store";
import {
  DOOR,
  type Catalog,
  type Design,
  type DesignReport,
  type Size,
} from "../../worker-api";
import {
  commit,
  connect as connectFn,
  historyOf,
  redo as redoHistory,
  undo as undoHistory,
  type EditResult,
  type History,
  type Tile,
} from "./edits";

/** The service a new room is built for. */
export const DEFAULT_SERVICE = "bakery-orders";

/** What is selected on the floor. */
export type BuildSelection =
  | { readonly kind: "piece"; readonly id: string }
  | { readonly kind: "door" }
  | { readonly kind: "cable"; readonly from: string; readonly to: string }
  | null;

/** A card being dragged from the drawer, and where the pointer is. */
export interface Drag {
  readonly kind: string;
  readonly size: Size;
  readonly x: number;
  readonly y: number;
  /** The floor tile under the pointer, or null off the floor. */
  readonly tile: Tile | null;
}

interface BuildState {
  /** Whether the drawer is open and clicks on the floor build. */
  readonly active: boolean;
  /** The design and its undo/redo history; null before the first build. */
  readonly history: History | null;
  readonly catalog: Catalog | null;
  /** What the worker found in the current design. */
  readonly report: DesignReport | null;
  readonly selection: BuildSelection;
  readonly tab: string;
  /** The size picked on each card, by component. */
  readonly cardSizes: Readonly<Record<string, Size>>;
  readonly drag: Drag | null;
  /** Why the last edit could not be made, until the next one. */
  readonly notice: string | null;
  /**
   * The cable just made by clicking two pieces, while its callee is
   * selected: the bar offers sync or async for it.
   */
  readonly lastCable: { readonly from: string; readonly to: string } | null;
  /** The unlocks.json level whose cards the drawer offers (a level's); undefined: content's default. */
  readonly cardsLevel: string | undefined;
}

export const useBuild = create<BuildState>()(() => ({
  active: false,
  history: null,
  catalog: null,
  report: null,
  selection: null,
  tab: "run",
  cardSizes: {},
  drag: null,
  notice: null,
  lastCable: null,
  cardsLevel: undefined,
}));

/** The design on the floor now, if any. */
export const currentDesign = (): Design | null =>
  useBuild.getState().history?.present ?? null;

/** Sends a design to the worker to run, and keeps its report. */
async function run(design: Design): Promise<void> {
  const report = await sim().loadDesign(design);
  // A newer edit may have gone out meanwhile: keep the latest one's report.
  if (currentDesign() === design) useBuild.setState({ report });
}

async function refreshCatalog(design: Design): Promise<void> {
  const catalog = await sim().getCatalog(
    design.service,
    useBuild.getState().cardsLevel,
  );
  useBuild.setState({ catalog });
}

/** Starts building on a design: a fresh history, the catalog for its service. */
async function startWith(design: Design): Promise<void> {
  useBuild.setState({
    history: historyOf(design),
    selection: null,
    notice: null,
    report: null,
  });
  useUi.getState().setSelected(null);
  await refreshCatalog(design);
  await run(design);
}

/**
 * Starts building a level: its empty room, with only the cards the level
 * unlocks, and the drawer open.
 */
export function startLevelBuild(design: Design, cardsLevel: string): void {
  useBuild.setState({ active: true, cardsLevel, tab: "run" });
  send(() => startWith(design));
}

/** Leaves build mode's level state (back to the sandbox's cards). */
export function resetBuild(): void {
  useBuild.setState({
    active: false,
    history: null,
    catalog: null,
    report: null,
    selection: null,
    cardsLevel: undefined,
  });
}

/**
 * Opens the drawer. The first time, the scenario on the floor becomes the
 * design to build on (a design already running stays as it is).
 */
export function openBuild(): void {
  useBuild.setState({ active: true, notice: null });
  useUi.getState().setSelected(null);
  if (currentDesign() !== null) return;
  const id = useUi.getState().frame?.scenario.id;
  send(async (api) => {
    const design =
      id === undefined
        ? await api.newDesign(DEFAULT_SERVICE)
        : await api.scenarioDesign(id);
    await startWith(design);
  });
}

export function closeBuild(): void {
  useBuild.setState({ active: false, selection: null, drag: null });
  useUi.getState().setSelected(null);
}

/** An empty room for a service (the bakery by default). */
export function newRoom(service = DEFAULT_SERVICE): void {
  send(async (api) => startWith(await api.newDesign(service)));
}

/**
 * Applies an edit to the current design: committed and run when it works,
 * else its reason shows as a notice. Returns the result.
 */
export function edit(f: (design: Design) => EditResult): EditResult | null {
  const h = useBuild.getState().history;
  if (h === null) return null;
  const result = f(h.present);
  if (!result.ok) {
    useBuild.setState({ notice: result.reason });
    return result;
  }
  useBuild.setState({ history: commit(h, result.design), notice: null });
  send(() => run(result.design));
  return result;
}

function travel(move: (h: History) => History): void {
  const h = useBuild.getState().history;
  if (h === null) return;
  const next = move(h);
  if (next === h) return;
  useBuild.setState({ history: next, selection: null, notice: null });
  send(() => run(next.present));
}

export const undo = () => travel(undoHistory);
export const redo = () => travel(redoHistory);

export function select(selection: BuildSelection): void {
  useBuild.setState({ selection, notice: null, lastCable: null });
  useUi
    .getState()
    .setSelected(selection?.kind === "piece" ? selection.id : null);
}

/** Saves the design as scenario JSON, downloaded as a file. */
export function save(): void {
  const design = currentDesign();
  if (design === null) return;
  send(async (api) => {
    const json = await api.exportDesign(design);
    const blob = new Blob([JSON.stringify(json, null, 2) + "\n"], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${slug(design.name) || "design"}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });
}

/** Loads a design (or any scenario file) from scenario JSON text. */
export function loadText(text: string): void {
  send(async (api) => {
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(
        "That file isn't JSON. Load a design saved from here, or a scenario file.",
      );
    }
    await startWith(await api.importDesign(json));
  });
}

function slug(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/**
 * A click on a piece (or the door, DOOR) while building: with another
 * piece or the door selected, connects it to this one and selects this
 * one, so clicking door, lb, app, db in turn wires a chain (the bar offers
 * sync or async for the cable just made); on the selected piece,
 * deselects it; else selects it.
 */
export function clickPiece(id: string): void {
  const { selection } = useBuild.getState();
  const from =
    selection?.kind === "piece"
      ? selection.id
      : selection?.kind === "door"
        ? DOOR
        : null;
  if (from === id) return select(null);
  if (from !== null) {
    const result = edit((d) => connectFn(d, from, id));
    if (result?.ok === true) {
      select({ kind: "piece", id });
      useBuild.setState({ lastCable: { from, to: id } });
    }
    return;
  }
  select(id === DOOR ? { kind: "door" } : { kind: "piece", id });
}
