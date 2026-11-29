// Build mode's floating UI: the drawer of cards that slides up from the
// bottom (tabs by job), the bar for what is selected on the floor, the
// messages about the design, and the keyboard. Drag a card onto the floor
// to place it; click two pieces to connect them; Delete removes the
// selection; Ctrl+Z / Ctrl+Shift+Z undo and redo.
import { useEffect, useRef, type PointerEvent, type ReactNode } from "react";
import { floorPointAt } from "../../scene/pointer";
import { theme } from "../../scene/theme";
import { useUi } from "../../store";
import {
  DOOR,
  SIZES,
  type CatalogCard,
  type Design,
  type Size,
} from "../../worker-api";
import {
  closeBuild,
  currentDesign,
  edit,
  loadText,
  newRoom,
  openBuild,
  redo,
  save,
  select,
  undo,
  useBuild,
} from "./buildStore";
import { priceText, SIZE_LABELS, sizeText } from "./cards";
import {
  addPiece,
  buildRoom,
  onFloor,
  removeCable,
  removePiece,
  setCableMode,
  setInstances,
  setSize,
  type Tile,
} from "./edits";

/** The plan point under the pointer as a floor tile, or null off the floor. */
function tileAt(x: number, y: number): Tile | null {
  const p = floorPointAt(x, y);
  if (p === null) return null;
  const cell = theme.grid.cellSize;
  const tile = { u: p.u / cell, v: p.v / cell };
  const rounded = { u: Math.round(tile.u), v: Math.round(tile.v) };
  return onFloor(rounded, buildRoom(currentDesign())) ? tile : null;
}

/** The "Build" button in the data center, which opens the drawer. */
export function BuildButton() {
  const active = useBuild((s) => s.active);
  if (active) return null;
  return (
    <button type="button" className="build-open" onClick={openBuild}>
      Build
    </button>
  );
}

/** Everything build mode shows while the drawer is open. */
export function BuildUi() {
  const active = useBuild((s) => s.active);
  useBuildKeys(active);
  if (!active) return null;
  return (
    <>
      <BuildMessages />
      <BuildBar />
      <BuildDrawer />
      <DragChip />
    </>
  );
}

function BuildDrawer() {
  const catalog = useBuild((s) => s.catalog);
  const tab = useBuild((s) => s.tab);
  const canUndo = useBuild((s) => (s.history?.past.length ?? 0) > 0);
  const canRedo = useBuild((s) => (s.history?.future.length ?? 0) > 0);
  const file = useRef<HTMLInputElement>(null);
  const cards = catalog?.cards.filter((c) => c.tabs.includes(tab)) ?? [];
  return (
    <section className="build-drawer" aria-label="Build">
      <header className="build-head">
        <div className="build-title">
          <strong>Build</strong>
          {catalog?.service != null && (
            <span>
              for {catalog.service.name.toLowerCase()}
              {catalog.service.needs.length > 0 && (
                <> · needs {catalog.service.needs.join(", ").toLowerCase()}</>
              )}
            </span>
          )}
        </div>
        <div className="build-tabs" role="tablist">
          {catalog?.tabs.map((t) => {
            const count = catalog.cards.filter((c) =>
              c.tabs.includes(t.id),
            ).length;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={t.id === tab}
                disabled={count === 0}
                onClick={() => useBuild.setState({ tab: t.id })}
              >
                {t.name}
              </button>
            );
          })}
        </div>
        <div className="build-tools">
          <button
            type="button"
            onClick={undo}
            disabled={!canUndo}
            title="Undo (Ctrl+Z)"
          >
            Undo
          </button>
          <button
            type="button"
            onClick={redo}
            disabled={!canRedo}
            title="Redo (Ctrl+Shift+Z)"
          >
            Redo
          </button>
          <button type="button" onClick={() => newRoom()}>
            Empty room
          </button>
          <button type="button" onClick={() => file.current?.click()}>
            Load
          </button>
          <button type="button" onClick={save}>
            Save
          </button>
          <input
            ref={file}
            type="file"
            accept=".json,application/json"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f !== undefined) void f.text().then(loadText);
            }}
          />
          <button type="button" className="primary" onClick={closeBuild}>
            Done
          </button>
        </div>
      </header>
      <div className="build-cards">
        {cards.map((card) => (
          <Card key={card.component} card={card} />
        ))}
      </div>
    </section>
  );
}

/** A card: drag it onto the floor to place one. */
function Card({ card }: { readonly card: CatalogCard }) {
  const size = useBuild((s) => s.cardSizes[card.component] ?? "small");
  const onPointerDown = (e: PointerEvent<HTMLElement>) => {
    if ((e.target as HTMLElement).closest("button") !== null) return;
    if (e.button !== 0) return;
    e.preventDefault();
    startDrag(card.component, size, e.clientX, e.clientY);
  };
  const detail = sizeText(card, size);
  return (
    <article
      className="build-card"
      onPointerDown={onPointerDown}
      data-kind={card.component}
      aria-label={`${card.name}: drag onto the floor to place`}
    >
      <header>
        <span
          className="build-swatch"
          style={{ background: kindColor(card.component) }}
        />
        <div>
          <h3>{card.name}</h3>
          <small>{card.product}</small>
        </div>
      </header>
      <p className="good" title={card.strength}>
        ✓ {card.strength}
      </p>
      <p className="bad" title={card.weakness}>
        ✗ {card.weakness}
      </p>
      <p className="best">
        <span>Best for</span> {card.bestFor}
      </p>
      {card.aloneHint !== null ? (
        <ul className="build-reqs">
          <li
            data-met={false}
            title={card.requirements
              .filter((r) => !r.met)
              .map((r) => r.reason)
              .join(" ")}
          >
            ✗ {card.aloneHint}
          </li>
        </ul>
      ) : (
        card.requirements.length > 0 && (
          <ul className="build-reqs">
            {card.requirements.map((r) => (
              <li
                key={r.label}
                data-met={r.met}
                title={r.reason ?? `${card.name} supports this`}
              >
                {r.met ? "✓" : "✗"} {r.label}
              </li>
            ))}
          </ul>
        )
      )}
      <footer>
        <strong className="price">{priceText(card, size)}</strong>
        {card.sizes !== null && (
          <div className="build-sizes" role="group" aria-label="Size">
            {SIZES.map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={s === size}
                title={sizeText(card, s) ?? s}
                onClick={() =>
                  useBuild.setState((st) => ({
                    cardSizes: { ...st.cardSizes, [card.component]: s },
                  }))
                }
              >
                {SIZE_LABELS[s]}
              </button>
            ))}
          </div>
        )}
      </footer>
      {detail !== null && <small className="size-detail">{detail}</small>}
    </article>
  );
}

function kindColor(kind: string): string {
  const k = (theme.kinds as Record<string, { color: string } | undefined>)[
    kind
  ];
  return k?.color ?? theme.fallbackKind.color;
}

/** Follows the pointer from a card to the floor; drops a piece there. */
function startDrag(kind: string, size: Size, x: number, y: number): void {
  useBuild.setState({ drag: { kind, size, x, y, tile: tileAt(x, y) } });
  const move = (e: globalThis.PointerEvent) => {
    useBuild.setState({
      drag: {
        kind,
        size,
        x: e.clientX,
        y: e.clientY,
        tile: overDrawer(e) ? null : tileAt(e.clientX, e.clientY),
      },
    });
  };
  const up = (e: globalThis.PointerEvent) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", cancel);
    const tile = overDrawer(e) ? null : tileAt(e.clientX, e.clientY);
    useBuild.setState({ drag: null });
    if (tile === null) return;
    // Placed, not selected: the next click starts a connection afresh.
    select(null);
    edit((d) => addPiece(d, kind, size, tile));
  };
  const cancel = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", cancel);
    useBuild.setState({ drag: null });
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", cancel);
}

function overDrawer(e: globalThis.PointerEvent): boolean {
  const el = document.elementFromPoint(e.clientX, e.clientY);
  return el?.closest(".build-drawer") != null;
}

/** The card under the pointer while dragging. */
function DragChip() {
  const drag = useBuild((s) => s.drag);
  const name = useBuild(
    (s) =>
      s.catalog?.cards.find((c) => c.component === s.drag?.kind)?.name ?? "",
  );
  if (drag === null) return null;
  return (
    <div
      className="build-drag"
      style={{ transform: `translate(${drag.x + 12}px, ${drag.y + 12}px)` }}
      data-over-floor={drag.tile !== null}
    >
      {name}
      {drag.tile === null ? " · drop it on the floor" : ""}
    </div>
  );
}

/** What is selected on the floor, and what can be done to it. */
function BuildBar() {
  const selection = useBuild((s) => s.selection);
  const design = useBuild((s) => s.history?.present ?? null);
  const catalog = useBuild((s) => s.catalog);
  const notice = useBuild((s) => s.notice);
  if (design === null) return null;
  let body: ReactNode = (
    <span className="build-hint">
      Drag a card onto the floor. Click a piece, then another, to connect them.
    </span>
  );
  if (selection?.kind === "door") {
    body = (
      <span className="build-hint">
        <strong>{catalog?.service?.door ?? "The door"}</strong>: now click the
        piece that should answer its visitors.
      </span>
    );
  } else if (selection?.kind === "piece") {
    body = <PieceBar design={design} id={selection.id} />;
  } else if (selection?.kind === "cable") {
    body = <CableBar design={design} from={selection.from} to={selection.to} />;
  }
  return (
    <div className="build-bar" role="toolbar" aria-label="Selection">
      {body}
      {notice !== null && <span className="build-notice">{notice}</span>}
    </div>
  );
}

function PieceBar({
  design,
  id,
}: {
  readonly design: Design;
  readonly id: string;
}) {
  const piece = design.pieces.find((p) => p.id === id);
  const card = useBuild((s) =>
    s.catalog?.cards.find((c) => c.component === piece?.kind),
  );
  if (piece === undefined) return null;
  const sizes = card?.sizes?.map((s) => s.id) ?? ["small" as const];
  return (
    <>
      <span
        title={
          card === undefined
            ? undefined
            : (sizeText(card, piece.size) ?? undefined)
        }
      >
        <strong>{piece.id}</strong> {card?.name ?? piece.kind}
      </span>
      {card?.sizes != null && (
        <div className="build-sizes" role="group" aria-label="Size">
          {SIZES.map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={s === piece.size}
              title={sizeText(card, s) ?? s}
              onClick={() => edit((d) => setSize(d, id, s, sizes))}
            >
              {SIZE_LABELS[s]}
            </button>
          ))}
        </div>
      )}
      <div className="stepper" aria-label="Instances">
        <button
          type="button"
          aria-label="One fewer instance"
          disabled={piece.instances <= 1}
          onClick={() => edit((d) => setInstances(d, id, piece.instances - 1))}
        >
          −
        </button>
        <span className="count">×{piece.instances}</span>
        <button
          type="button"
          aria-label="One more instance"
          onClick={() => edit((d) => setInstances(d, id, piece.instances + 1))}
        >
          +
        </button>
      </div>
      <JustConnected design={design} to={id} />
      <span className="build-hint">Click a piece to connect {id} to it.</span>
      <button
        type="button"
        className="danger"
        onClick={() => deleteSelection()}
      >
        Delete
      </button>
    </>
  );
}

/** Sync or async for the cable just made into this piece by clicking. */
function JustConnected({
  design,
  to,
}: {
  readonly design: Design;
  readonly to: string;
}) {
  const last = useBuild((s) => s.lastCable);
  if (last === null || last.to !== to || last.from === DOOR) return null;
  const cable = design.cables.find(
    (c) => c.from === last.from && c.to === last.to,
  );
  if (cable === undefined) return null;
  return <ModeChooser from={cable.from} to={cable.to} mode={cable.mode} />;
}

/** Whether `from` waits for `to` (sync) or hands the work off (async). */
function ModeChooser({
  from,
  to,
  mode,
}: {
  readonly from: string;
  readonly to: string;
  readonly mode: "sync" | "async";
}) {
  const set = (m: "sync" | "async") => {
    // Changing the mode keeps the chooser open on the same cable.
    const last = useBuild.getState().lastCable;
    edit((d) => setCableMode(d, from, to, m));
    useBuild.setState({ lastCable: last });
  };
  return (
    <div
      className="build-modes"
      role="group"
      aria-label={`How ${from} calls ${to}`}
    >
      <button
        type="button"
        aria-pressed={mode === "sync"}
        onClick={() => set("sync")}
      >
        {from} waits for {to} <small>sync</small>
      </button>
      <button
        type="button"
        aria-pressed={mode === "async"}
        onClick={() => set("async")}
      >
        Hands it off <small>async</small>
      </button>
    </div>
  );
}

function CableBar({
  design,
  from,
  to,
}: {
  readonly design: Design;
  readonly from: string;
  readonly to: string;
}) {
  const door = from === DOOR;
  const cable = design.cables.find((c) => c.from === from && c.to === to);
  const doorName = useBuild((s) => s.catalog?.service?.door ?? "The door");
  if (!door && cable === undefined) return null;
  return (
    <>
      <span>
        <strong>{door ? doorName : from}</strong> → <strong>{to}</strong>
      </span>
      {!door && <ModeChooser from={from} to={to} mode={cable!.mode} />}
      <button
        type="button"
        className="danger"
        onClick={() => deleteSelection()}
      >
        Delete
      </button>
    </>
  );
}

function deleteSelection(): void {
  const { selection } = useBuild.getState();
  if (selection === null || selection.kind === "door") return;
  const result =
    selection.kind === "piece"
      ? edit((d) => removePiece(d, selection.id))
      : edit((d) => removeCable(d, selection.from, selection.to));
  if (result?.ok === true) select(null);
}

/** The worker's report on the design, in plain words. */
function BuildMessages() {
  const report = useBuild((s) => s.report);
  const errorRate = useUi((s) => s.frame?.snapshot?.totals.errorFraction ?? 0);
  if (report === null) return null;
  const ok = report.runs && report.problems.length === 0;
  return (
    <aside className="build-messages" aria-live="polite">
      {ok && (
        <p
          className="insight"
          data-tone={errorRate > 0.01 ? "warn" : undefined}
        >
          {errorRate > 0.01
            ? `Traffic is flowing, but ${Math.round(errorRate * 100)}% of requests fail. Hover a piece to see why.`
            : "Traffic is flowing. Watch the pieces: red means busy."}
        </p>
      )}
      {report.problems.map((p) => (
        <p
          key={p.message}
          className="insight"
          data-tone={p.level === "error" ? "bad" : "warn"}
        >
          {p.message}
        </p>
      ))}
    </aside>
  );
}

/** Delete, Escape, undo and redo while building (not while typing). */
function useBuildKeys(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, textarea, select") != null) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (mod && e.key.toLowerCase() === "y") {
        e.preventDefault();
        redo();
      } else if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        deleteSelection();
      } else if (e.key === "Escape") {
        select(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active]);
}
