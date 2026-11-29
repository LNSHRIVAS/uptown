// The build drawer's content: cards, services and unlocks name real
// components, tabs and requirements, and each service's traffic is valid.
import {
  cardDefaults,
  componentDefaults,
  serviceDefaults,
  unlocks,
} from "@uptown/content";
import { describe, expect, it } from "vitest";
import { validateClients } from "./clients";

const components = Object.keys(componentDefaults);

describe("cards", () => {
  it("one per component, each under known tabs, in plain words", () => {
    const tabs = cardDefaults.tabs.map((t) => t.id);
    expect(cardDefaults.cards.map((c) => c.component).sort()).toEqual(
      [...components].sort(),
    );
    for (const card of cardDefaults.cards) {
      expect(card.tabs.length).toBeGreaterThan(0);
      for (const tab of card.tabs) expect(tabs).toContain(tab);
      for (const text of [
        card.name,
        card.product,
        card.strength,
        card.weakness,
        card.bestFor,
      ]) {
        expect(text.trim().length).toBeGreaterThan(2);
      }
    }
  });

  it("every tab has a card", () => {
    for (const tab of cardDefaults.tabs) {
      expect(cardDefaults.cards.some((c) => c.tabs.includes(tab.id))).toBe(
        true,
      );
    }
  });
});

describe("unlocks", () => {
  it("name known cards, and the default level exists", () => {
    expect(unlocks.levels[unlocks.default]).toBeDefined();
    for (const level of Object.values(unlocks.levels)) {
      for (const id of level.cards) expect(components).toContain(id);
    }
    expect(unlocks.levels["starter"]?.cards).toEqual([
      "server",
      "database",
      "cache",
    ]);
  });
});

describe("services", () => {
  it("say why they need what they need, and send valid traffic", () => {
    for (const service of Object.values(serviceDefaults)) {
      for (const [key, need] of Object.entries(service.requirements)) {
        expect([
          "needsTransactions",
          "needsJoins",
          "needsStrongConsistency",
        ]).toContain(key);
        expect(need!.reason.length).toBeGreaterThan(10);
      }
      expect(() =>
        validateClients(
          service.clients.map((c) => ({ ...c, to: "door" })) as never,
        ),
      ).not.toThrow();
      for (const c of service.clients)
        expect(c.source.length).toBeGreaterThan(10);
    }
    expect(
      serviceDefaults["bakery-orders"]?.requirements.needsTransactions?.value,
    ).toBe(true);
  });
});
