// Turns sourced content defaults into the plain numbers the engine uses.

import type { ComponentDefaults } from "@uptown/content";
import type { Capabilities, ComponentSpec, Consistency } from "./types";

/** Builds a ComponentSpec from a component's sourced defaults in @uptown/content. */
export function componentSpecFromContent(
  defaults: ComponentDefaults,
): ComponentSpec {
  return Object.freeze({
    id: defaults.id,
    name: defaults.name,
    serviceTimeMs: defaults.serviceTimeMs.value,
    ...(defaults.readServiceTimeMs === undefined
      ? {}
      : { readServiceTimeMs: defaults.readServiceTimeMs.value }),
    ...(defaults.writeServiceTimeMs === undefined
      ? {}
      : { writeServiceTimeMs: defaults.writeServiceTimeMs.value }),
    ...capabilitiesOf(defaults),
    concurrencyPerInstance: defaults.concurrencyPerInstance.value,
    costPerInstanceHour: defaults.costPerInstanceHour.value,
    queueCapacity: defaults.queueCapacity.value,
    timeoutMs: defaults.timeoutMs.value,
    healthChecks: defaults.healthChecks?.value ?? false,
    hitRate: defaults.hitRate?.value ?? 0,
    failOpen: defaults.failOpen?.value ?? false,
    aside: defaults.aside?.value ?? false,
  });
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
