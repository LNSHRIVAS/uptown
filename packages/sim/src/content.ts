// Turns sourced content defaults into the plain numbers the engine uses.

import type { ComponentDefaults } from "@uptown/content";
import type { ComponentSpec } from "./types";

/** Builds a ComponentSpec from a component's sourced defaults in @uptown/content. */
export function componentSpecFromContent(
  defaults: ComponentDefaults,
): ComponentSpec {
  return Object.freeze({
    id: defaults.id,
    name: defaults.name,
    serviceTimeMs: defaults.serviceTimeMs.value,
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
