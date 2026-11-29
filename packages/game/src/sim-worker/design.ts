// Build mode in the worker: the drawer's cards with their prices and
// requirement hints, and designs (what the player builds, plain data) to
// and from scenarios. A design becomes a scenario like any shipped one,
// so the simulation runs it unchanged; what it gets wrong shows up in the
// run, not as a refusal (CLAUDE.md principle 2). The only rule-based
// hints are the engine's requirement checks. Pure functions, tested.
import {
  cardDefaults,
  componentDefaults,
  serviceDefaults,
  simDefaults,
  unlocks,
  type ComponentDefaults,
  type ServiceDefaults,
} from "@uptown/content";
import {
  checkRequirements,
  componentSpecFromContent,
  parseScenario,
  writePathStores,
  type NodeInstance,
  type Scenario,
  type ServiceRequirements,
} from "@uptown/sim";
import { autoCells } from "../scene/layout";
import { theme } from "../scene/theme";
import {
  DOOR,
  SIZES,
  type CardRequirement,
  type Catalog,
  type CatalogCard,
  type Design,
  type DesignCable,
  type DesignPiece,
  type DesignProblem,
  type DesignReport,
  type ServiceInfo,
  type Size,
} from "../worker-api";

const components = componentDefaults as Readonly<
  Record<string, ComponentDefaults>
>;

type RequirementKey = keyof ServiceRequirements;

/** Each requirement in plain words, in the engine's order. */
const NEEDS: readonly { key: RequirementKey; label: string }[] = [
  { key: "needsTransactions", label: "Transactions" },
  { key: "needsJoins", label: "Joins" },
  { key: "needsStrongConsistency", label: "Strong consistency" },
];

/** What a service's content says it needs, as the engine takes it. */
function requirementsOf(service: ServiceDefaults): ServiceRequirements {
  const out: Partial<Record<RequirementKey, boolean>> = {};
  for (const { key } of NEEDS) {
    if (service.requirements[key]?.value === true) out[key] = true;
  }
  return out;
}

function serviceInfo(service: ServiceDefaults): ServiceInfo {
  const reqs = requirementsOf(service);
  return {
    id: service.id,
    name: service.name,
    door: service.door,
    description: service.description,
    needs: NEEDS.filter((n) => reqs[n.key] === true).map((n) => n.label),
  };
}

function serviceOf(id: string | null): ServiceDefaults | null {
  if (id === null) return null;
  return serviceDefaults[id] ?? null;
}

const monthly = (perHour: number) => perHour * simDefaults.hoursPerMonth.value;

/**
 * The build drawer's cards: those the level unlocks (content's
 * unlocks.json; the default level when none is named), each with its
 * price per size and, for a card that stores data, whether it meets each
 * of the service's requirements, by the engine's own requirement check.
 */
export function catalog(service: string | null, level?: string): Catalog {
  const levelId = level ?? unlocks.default;
  const unlocked = unlocks.levels[levelId];
  if (unlocked === undefined) {
    throw new Error(
      `Unknown level "${levelId}"; expected one of ${Object.keys(unlocks.levels).join(", ")}`,
    );
  }
  const svc = serviceOf(service);
  const reqs = svc === null ? {} : requirementsOf(svc);
  const cards = cardDefaults.cards
    .filter((c) => unlocked.cards.includes(c.component))
    .map((card): CatalogCard => {
      const defaults = components[card.component]!;
      return {
        ...card,
        sizes:
          defaults.sizes === undefined
            ? null
            : SIZES.map((id) => {
                const size = defaults.sizes![id];
                return {
                  id,
                  product: size.name,
                  servers: size.concurrencyPerInstance,
                  monthly: monthly(size.costPerInstanceHour),
                };
              }),
        monthly: monthly(defaults.costPerInstanceHour.value),
        perMillionRequests: defaults.costPerMillionRequests?.value ?? null,
        requirements: cardRequirements(card.name, defaults, reqs),
        aloneHint:
          card.aloneHint === undefined || svc === null
            ? null
            : card.aloneHint.replace("{records}", svc.records ?? "its data"),
      };
    });
  return {
    level: levelId,
    tabs: cardDefaults.tabs,
    cards,
    service: svc === null ? null : serviceInfo(svc),
  };
}

/**
 * Whether a component would meet each requirement as the store a service's
 * writes end at: the engine's checkRequirements on one node of it. Empty
 * for a component that stores no data (it passes writes on).
 */
function cardRequirements(
  name: string,
  defaults: ComponentDefaults,
  reqs: ServiceRequirements,
): CardRequirement[] {
  if (defaults.supportsTransactions === undefined) return [];
  const node: NodeInstance = {
    id: defaults.id,
    spec: componentSpecFromContent(defaults),
    instances: 1,
  };
  const unmet = checkRequirements(reqs, [node]);
  return NEEDS.filter((n) => reqs[n.key] === true).map((n) => {
    const miss = unmet.find((u) => u.requirement === n.key);
    return {
      label: n.label,
      met: miss === undefined,
      reason:
        miss === undefined
          ? null
          : `${name} ${miss.reason.slice(miss.reason.lastIndexOf("which ") + "which ".length)}`,
    };
  });
}

/** An empty room for a service: no pieces, its townsfolk at the door. */
export function newDesign(serviceId: string): Design {
  const service = serviceOf(serviceId);
  if (service === null) throw new Error(`Unknown service "${serviceId}"`);
  return {
    name: `${service.name}: my design`,
    service: service.id,
    pieces: [],
    cables: [],
    clients: service.clients.map((client) => ({ to: null, client })),
  };
}

/** Floor tiles per plan step: a scenario "position" {x, y} is x × flow, y × row tiles. */
const FLOW = theme.layout.cell.flow;
const ROW = theme.layout.cell.row;
const round = (x: number) => Math.round(x * 10_000) / 10_000;

/** A design as scenario JSON: what the worker runs and what Save writes. */
export function designToScenario(design: Design): Record<string, unknown> {
  const service = serviceOf(design.service);
  return {
    name: design.name,
    description:
      service === null
        ? "A design built in the data center."
        : `A design for ${service.name.toLowerCase()}, built in the data center. ${service.description}`,
    ...(design.service === null ? {} : { service: design.service }),
    seed: 1,
    durationSeconds: 600,
    nodes: design.pieces.map((p) => ({
      ...p.extra,
      id: p.id,
      component: p.kind,
      ...(p.instances === 1 ? {} : { instances: p.instances }),
      ...(p.size === "small" ? {} : { size: p.size }),
      position: { x: round(p.tile.u / FLOW), y: round(p.tile.v / ROW) },
    })),
    edges: design.cables.map((c) => ({
      ...c.extra,
      from: c.from,
      to: c.to,
      ...(c.mode === "async" ? { mode: "async" } : {}),
    })),
    clients: design.clients
      .filter((c) => c.to !== null)
      .map((c) => ({ ...c.client, to: c.to })),
  };
}

/**
 * Scenario JSON (a saved design or any scenario file) as a design. The
 * file is checked by the engine first, so a broken file is refused with
 * what is wrong. Nodes without a position are placed by the data center's
 * automatic layout; everything else on a node or edge is kept as is.
 */
export function scenarioToDesign(json: unknown): Design {
  const scenario = parseScenario(json);
  const root = json as Record<string, unknown>;
  const rawNodes = root["nodes"] as readonly Record<string, unknown>[];
  const rawEdges = (root["edges"] ?? []) as readonly Record<string, unknown>[];
  const auto = autoCells({
    nodes: scenario.topology.nodes.map((n) => ({
      id: n.id,
      kind: n.spec.id,
      name: n.spec.name,
      position: scenario.positions[n.id] ?? null,
    })),
    edges: scenario.topology.edges.map((e) => ({
      from: e.from,
      to: e.to,
      mode: e.mode ?? "sync",
      filter: null,
    })),
    entries: scenario.clients.map((c) => c.to),
  });
  const pieces = rawNodes.map((raw, i): DesignPiece => {
    const node = scenario.topology.nodes[i]!;
    const cell = scenario.positions[node.id] ?? auto.get(node.id)!;
    const extra = omit(raw, [
      "id",
      "component",
      "instances",
      "size",
      "position",
    ]);
    return {
      id: node.id,
      kind: node.spec.id,
      size: scenario.sizes[node.id] ?? "small",
      instances: node.instances,
      tile: { u: Math.round(cell.x * FLOW), v: Math.round(cell.y * ROW) },
      ...(Object.keys(extra).length === 0 ? {} : { extra }),
    };
  });
  // Shift so the first column stands two tiles in from the door.
  const minU = Math.min(...pieces.map((p) => p.tile.u));
  const shifted = pieces.map((p) => ({
    ...p,
    tile: { u: p.tile.u - minU + 2, v: p.tile.v },
  }));
  const cables = rawEdges.map((raw, i): DesignCable => {
    const edge = scenario.topology.edges[i]!;
    const extra = omit(raw, ["from", "to", "mode"]);
    return {
      from: edge.from,
      to: edge.to,
      mode: edge.mode ?? "sync",
      ...(Object.keys(extra).length === 0 ? {} : { extra }),
    };
  });
  const rawClients = root["clients"] as readonly Record<string, unknown>[];
  const service = root["service"];
  return {
    name: scenario.name,
    service:
      typeof service === "string" && serviceOf(service) !== null
        ? service
        : null,
    pieces: shifted,
    cables,
    clients: rawClients.map((raw) => {
      return { to: raw["to"] as string, client: omit(raw, ["to"]) };
    }),
  };
}

/** A design's piece in plain words: its id and what it is. */
function named(design: Design, id: string): string {
  const piece = design.pieces.find((p) => p.id === id);
  if (piece === undefined) return id;
  const card = cardDefaults.cards.find((c) => c.component === piece.kind);
  return `the ${(card?.name ?? piece.kind).toLowerCase()} "${id}"`;
}

/** A cycle among the design's cables, as piece ids from and back to the first; null if none. */
export function findLoop(design: Design): string[] | null {
  const next = new Map<string, string[]>();
  for (const c of design.cables) {
    if (!next.has(c.from)) next.set(c.from, []);
    next.get(c.from)!.push(c.to);
  }
  const state = new Map<string, "open" | "done">();
  const stack: string[] = [];
  const visit = (id: string): string[] | null => {
    if (state.get(id) === "done") return null;
    if (state.get(id) === "open") {
      return [...stack.slice(stack.indexOf(id)), id];
    }
    state.set(id, "open");
    stack.push(id);
    for (const to of next.get(id) ?? []) {
      const loop = visit(to);
      if (loop !== null) return loop;
    }
    stack.pop();
    state.set(id, "done");
    return null;
  };
  for (const p of design.pieces) {
    const loop = visit(p.id);
    if (loop !== null) return loop;
  }
  return null;
}

/** The pieces traffic from the door reaches, following the cables. */
function reachable(design: Design): Set<string> {
  const seen = new Set<string>();
  const queue = design.clients
    .map((c) => c.to)
    .filter((to): to is string => to !== null);
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const c of design.cables) if (c.from === id) queue.push(c.to);
  }
  return seen;
}

/**
 * Checks a design and builds what the worker runs: the design itself when
 * it can run, else its pieces idle (no traffic, and no cables if they
 * make a loop) so the room still shows them. Errors say why traffic cannot
 * flow yet, warnings what will go wrong when it does, all in plain words.
 * Nothing is refused for being a poor choice: the simulation shows it.
 */
export function designReport(design: Design): {
  readonly report: DesignReport;
  readonly scenario: Scenario;
} {
  const problems: DesignProblem[] = [];
  const service = serviceOf(design.service);
  const door = service?.door ?? "the door";
  const doorName = door.charAt(0).toLowerCase() + door.slice(1);
  const error = (message: string, pieces: string[] = []) =>
    problems.push({ level: "error", message, pieces });
  const warn = (message: string, pieces: string[] = []) =>
    problems.push({ level: "warning", message, pieces });

  if (design.pieces.length === 0) {
    error("The room is empty. Drag a card from the drawer onto the floor.");
  } else if (design.clients.length === 0) {
    error("No traffic comes in: this design has no townsfolk at its door.");
  } else if (design.clients.every((c) => c.to === null)) {
    error(
      `Nothing is connected to ${doorName} yet. Click the door, then the piece that should answer it.`,
    );
  }
  const loop = findLoop(design);
  if (loop !== null) {
    error(
      `These cables make a loop (${loop.join(" → ")}): requests would go round forever. Delete one of them.`,
      loop.slice(0, -1),
    );
  }

  let scenario: Scenario | null = null;
  if (problems.length === 0) {
    try {
      scenario = parseScenario(designToScenario(design));
    } catch (e) {
      error(
        `This design cannot run: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  if (design.pieces.length > 0 && design.clients.some((c) => c.to !== null)) {
    const reached = reachable(design);
    for (const p of design.pieces) {
      if (!reached.has(p.id)) {
        warn(
          `${capitalise(named(design, p.id))} isn't connected to ${doorName}, so no traffic reaches it.`,
          [p.id],
        );
      }
    }
  }

  let unmetCount = 0;
  if (scenario !== null && service !== null) {
    const reqs = requirementsOf(service);
    const entries = [
      ...new Set(design.clients.map((c) => c.to).filter((t) => t !== null)),
    ] as string[];
    const said = new Set<string>();
    for (const entry of entries) {
      const stores = writePathStores(scenario.topology, entry);
      for (const unmet of checkRequirements(reqs, stores)) {
        unmetCount++;
        const message = unmet.reason.replace(/^The service/, `${service.name}`);
        if (said.has(message)) continue;
        said.add(message);
        warn(message, [unmet.nodeId]);
      }
    }
  }

  return {
    report: {
      runs: scenario !== null,
      problems,
      ordersSafe: scenario !== null && unmetCount === 0,
    },
    scenario: scenario ?? idle(design, loop !== null),
  };
}

/** The design's pieces with no traffic (and without its cables if they loop). */
function idle(design: Design, looped: boolean): Scenario {
  const json = designToScenario({
    ...design,
    cables: looped ? [] : design.cables,
    clients: [],
  });
  try {
    return parseScenario(json);
  } catch {
    return parseScenario({ ...json, edges: [] });
  }
}

/** A record without some of its keys. */
function omit(
  raw: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(raw).filter(([k]) => !keys.includes(k)),
  );
}

function capitalise(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** A card's name for a component, in lower case: "app server". */
function kindName(kind: string): string {
  const card = cardDefaults.cards.find((c) => c.component === kind);
  return (card?.name ?? kind).toLowerCase();
}

const article = (word: string) => (/^[aeiou]/.test(word) ? "an" : "a");

/**
 * What changed from one design to the next, in plain words for the
 * postmortem ("added a cache and set app to 3 instances"). At most the
 * first three changes; "rebuilt the room" when nothing visible changed.
 */
export function designChange(before: Design | null, after: Design): string {
  const changes: string[] = [];
  const old = new Map((before?.pieces ?? []).map((p) => [p.id, p]));
  const now = new Map(after.pieces.map((p) => [p.id, p]));
  for (const p of after.pieces) {
    const was = old.get(p.id);
    const name = kindName(p.kind);
    if (was === undefined) {
      changes.push(
        p.instances > 1
          ? `added ${p.instances} ${name}s`
          : `added ${article(name)} ${name}`,
      );
      continue;
    }
    if (was.instances !== p.instances) {
      changes.push(
        `ran ${p.id} on ${p.instances} instance${p.instances === 1 ? "" : "s"} (was ${was.instances})`,
      );
    }
    if (was.size !== p.size) changes.push(`made ${p.id} ${p.size}`);
  }
  for (const p of before?.pieces ?? []) {
    if (!now.has(p.id)) changes.push(`removed ${p.id}`);
  }
  const key = (c: { from: string; to: string }) => `${c.from}→${c.to}`;
  const oldCables = new Set((before?.cables ?? []).map(key));
  const newCables = new Set(after.cables.map(key));
  for (const c of after.cables) {
    if (!oldCables.has(key(c))) changes.push(`connected ${c.from} to ${c.to}`);
  }
  for (const c of before?.cables ?? []) {
    if (!newCables.has(key(c)))
      changes.push(`unplugged ${c.from} from ${c.to}`);
  }
  if (changes.length === 0) return "rebuilt the room";
  const shown = changes.slice(0, 3);
  return shown.length === 1
    ? shown[0]!
    : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)!}`;
}

/** Every size a piece of this kind may take: ["small"] for a one-size component. */
export function sizesOf(kind: string): readonly Size[] {
  return components[kind]?.sizes === undefined ? ["small"] : SIZES;
}

export { DOOR };
