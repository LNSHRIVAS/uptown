// What a drawer card says, as pure functions of the worker's catalog: its
// price for the chosen size, the size names, its requirement marks.
import type { CatalogCard, Size } from "../../worker-api";

/** Dollars rounded for reading: "$25", "$520", "$1.20". */
export function money(dollars: number): string {
  if (dollars >= 10) return `$${Math.round(dollars)}`;
  return `$${dollars.toFixed(2).replace(/\.00$/, "")}`;
}

/**
 * A card's price at a size: per month for one instance, plus its request
 * fee when it has one (a CDN, a queue). A service with no hourly price
 * reads as its request fee alone.
 */
export function priceText(card: CatalogCard, size: Size): string {
  const monthly =
    card.sizes?.find((s) => s.id === size)?.monthly ?? card.monthly;
  const perMillion =
    card.perMillionRequests === null
      ? null
      : `${money(card.perMillionRequests)} per million requests`;
  if (monthly === 0 && perMillion !== null) return perMillion;
  const base = `${money(monthly)}/month`;
  return perMillion === null ? base : `${base} + ${perMillion}`;
}

/** What a size buys, in plain words: "Standard-2X · 6 at once". */
export function sizeText(card: CatalogCard, size: Size): string | null {
  const s = card.sizes?.find((x) => x.id === size);
  if (s === undefined) return null;
  return `${s.product} · ${s.servers} at once`;
}

/** The size labels on a card's selector. */
export const SIZE_LABELS: Readonly<Record<Size, string>> = {
  small: "S",
  medium: "M",
  large: "L",
};
