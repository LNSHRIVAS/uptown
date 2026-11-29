// Turns sourced content defaults into the plain numbers the engine uses.

import {
  queryProfileDefaults,
  type ComponentDefaults,
  type QueryCounts,
  type SizeId,
} from "@uptown/content";
import {
  REQUEST_TYPES,
  type Capabilities,
  type ComponentSpec,
  type Consistency,
  type QueryMix,
  type QueryProfile,
  type RequestType,
} from "./types";

/** Thrown when content names a query profile that does not exist. */
export class ContentError extends Error {
  override name = "ContentError";
}

/**
 * Builds a QueryProfile from query-profiles.json by id, with its indexed
 * version (indexedAs) resolved. Throws ContentError for an unknown id.
 */
export function queryProfileFromContent(id: string): QueryProfile {
  const defaults = queryProfileDefaults[id];
  if (defaults === undefined) {
    throw new ContentError(
      `Unknown query profile "${id}"; expected one of ${Object.keys(queryProfileDefaults).join(", ")}`,
    );
  }
  const indexedAs = defaults.indexedAs?.value;
  return Object.freeze({
    id: defaults.id,
    name: defaults.name,
    serviceTimeMs: defaults.serviceTimeMs.value,
    ...(indexedAs === undefined
      ? {}
      : { indexed: queryProfileFromContent(indexedAs) }),
  });
}

/**
 * Turns queries per request by profile id ({ "read": { "pk-lookup": 1 } })
 * into a QueryMix of resolved profiles. Throws ContentError for an unknown
 * profile or request type.
 */
export function queryMixFromContent(counts: QueryCounts): QueryMix {
  const mix: Partial<
    Record<string, readonly { profile: QueryProfile; count: number }[]>
  > = {};
  for (const [type, byProfile] of Object.entries(counts)) {
    if (!(REQUEST_TYPES as readonly string[]).includes(type)) {
      throw new ContentError(
        `Unknown request type "${type}" in queries; expected one of ${REQUEST_TYPES.join(", ")}`,
      );
    }
    mix[type] = Object.freeze(
      Object.entries(byProfile ?? {}).map(([id, count]) =>
        Object.freeze({ profile: queryProfileFromContent(id), count }),
      ),
    );
  }
  return Object.freeze(mix) as QueryMix;
}

/**
 * Builds a ComponentSpec from a component's sourced defaults in
 * @uptown/content, at one of its sizes (default small, the component's own
 * defaults): a size sets the servers per instance, the price and, if it
 * says so, the waiting room. Throws ContentError for a size the component
 * does not come in.
 */
export function componentSpecFromContent(
  defaults: ComponentDefaults,
  size: SizeId = "small",
): ComponentSpec {
  const spec = baseSpec(defaults);
  if (size === "small" && defaults.sizes === undefined) return spec;
  const chosen = defaults.sizes?.[size];
  if (chosen === undefined) {
    throw new ContentError(
      `Component "${defaults.id}" does not come in size "${size}"${
        defaults.sizes === undefined
          ? " (it has one size)"
          : `; expected one of ${Object.keys(defaults.sizes).join(", ")}`
      }`,
    );
  }
  return Object.freeze({
    ...spec,
    concurrencyPerInstance: chosen.concurrencyPerInstance,
    costPerInstanceHour: chosen.costPerInstanceHour,
    queueCapacity: chosen.queueCapacity ?? spec.queueCapacity,
  });
}

function baseSpec(defaults: ComponentDefaults): ComponentSpec {
  return Object.freeze({
    id: defaults.id,
    name: defaults.name,
    serviceTimeMs: defaults.serviceTimeMs.value,
    ...(defaults.queries === undefined
      ? {}
      : { queries: queryMixFromContent(defaults.queries.value) }),
    ...(defaults.poolSize === undefined
      ? {}
      : { poolSize: defaults.poolSize.value }),
    ...capabilitiesOf(defaults),
    concurrencyPerInstance: defaults.concurrencyPerInstance.value,
    costPerInstanceHour: defaults.costPerInstanceHour.value,
    queueCapacity: defaults.queueCapacity.value,
    timeoutMs: defaults.timeoutMs.value,
    healthChecks: defaults.healthChecks?.value ?? false,
    hitRate: defaults.hitRate?.value ?? 0,
    failOpen: defaults.failOpen?.value ?? false,
    aside: defaults.aside?.value ?? false,
    dropStaleRequests: defaults.dropStaleRequests?.value ?? false,
    ...(defaults.cachedTypes === undefined
      ? {}
      : { cachedTypes: requestTypes(defaults.cachedTypes.value, defaults.id) }),
    ...(defaults.serviceTimeByType === undefined
      ? {}
      : {
          serviceTimeByType: Object.freeze(
            Object.fromEntries(
              Object.entries(defaults.serviceTimeByType.value).map(
                ([type, ms]) => [requestTypes([type], defaults.id)[0], ms],
              ),
            ),
          ) as ComponentSpec["serviceTimeByType"],
        }),
    ...(defaults.costPerMillionRequests === undefined
      ? {}
      : { costPerMillionRequests: defaults.costPerMillionRequests.value }),
    ...(defaults.broker === undefined ? {} : { broker: defaults.broker.value }),
    ...(defaults.deliveryBatch === undefined
      ? {}
      : { deliveryBatch: defaults.deliveryBatch.value }),
  });
}

/** Checks a list of request type names. Throws ContentError for an unknown one. */
function requestTypes(
  names: readonly string[],
  componentId: string,
): readonly RequestType[] {
  return Object.freeze(
    names.map((name) => {
      const type = REQUEST_TYPES.find((t) => t === name);
      if (type === undefined) {
        throw new ContentError(
          `Component "${componentId}" names unknown request type "${name}"; expected one of ${REQUEST_TYPES.join(", ")}`,
        );
      }
      return type;
    }),
  );
}

/**
 * A data store's capabilities: all three fields, or none (a component that
 * stores nothing). The consistency value is checked with the topology.
 */
function capabilitiesOf(defaults: ComponentDefaults): {
  capabilities?: Capabilities;
} {
  const { supportsTransactions, supportsJoins, consistency } = defaults;
  if (
    supportsTransactions === undefined &&
    supportsJoins === undefined &&
    consistency === undefined
  )
    return {};
  if (
    supportsTransactions === undefined ||
    supportsJoins === undefined ||
    consistency === undefined
  ) {
    throw new RangeError(
      `Component "${defaults.id}" must set all of supportsTransactions, supportsJoins and consistency, or none`,
    );
  }
  return {
    capabilities: Object.freeze({
      supportsTransactions: supportsTransactions.value,
      supportsJoins: supportsJoins.value,
      consistency: consistency.value as Consistency,
    }),
  };
}
