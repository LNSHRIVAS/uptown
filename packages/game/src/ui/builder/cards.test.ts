import { describe, expect, it } from "vitest";
import type { CatalogCard } from "../../worker-api";
import { money, priceText, sizeText } from "./cards";

const card = (more: Partial<CatalogCard>): CatalogCard => ({
  component: "server",
  tabs: ["run"],
  name: "App server",
  product: "Rails",
  strength: "",
  weakness: "",
  bestFor: "",
  sizes: null,
  monthly: 24.82,
  perMillionRequests: null,
  requirements: [],
  aloneHint: null,
  ...more,
});

describe("drawer card text", () => {
  it("rounds money for reading", () => {
    expect(money(24.82)).toBe("$25");
    expect(money(519.76)).toBe("$520");
    expect(money(1.2)).toBe("$1.20");
    expect(money(1)).toBe("$1");
  });

  it("prices the chosen size, and request fees on top", () => {
    const sized = card({
      sizes: [
        { id: "small", product: "Standard-1X", servers: 3, monthly: 24.82 },
        { id: "medium", product: "Standard-2X", servers: 6, monthly: 49.64 },
        { id: "large", product: "Performance-L", servers: 24, monthly: 500 },
      ],
    });
    expect(priceText(sized, "small")).toBe("$25/month");
    expect(priceText(sized, "medium")).toBe("$50/month");
    expect(sizeText(sized, "large")).toBe("Performance-L · 24 at once");
    expect(sizeText(card({}), "large")).toBeNull();
    expect(
      priceText(card({ monthly: 0, perMillionRequests: 1.2 }), "small"),
    ).toBe("$1.20 per million requests");
    expect(
      priceText(card({ monthly: 16.4, perMillionRequests: 1 }), "small"),
    ).toBe("$16/month + $1 per million requests");
  });
});
