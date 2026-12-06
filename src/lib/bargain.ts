// Bargaining limits. Pure functions, shared by the dashboard and the WhatsApp assistant.
import type { Product, SalesRules } from "./types";

export const MAX_DISCOUNT_CAP = 50;

export const emptyRules = (): SalesRules => ({ floorPrice: null, maxDiscountPct: null, salesNotes: "" });

/**
 * The lowest price the assistant may agree to for this piece.
 * Both limits apply, so the stricter one (the higher price) wins:
 * a floor of ₹9,000 and a 20% cap on ₹10,000 means it stops at ₹9,000.
 */
export function lowestPrice(price: number, rules: SalesRules, defaultPct: number): number {
  const pct = Math.min(MAX_DISCOUNT_CAP, Math.max(0, rules.maxDiscountPct ?? defaultPct));
  const byPct = Math.ceil((price * (100 - pct)) / 100);
  const floor = rules.floorPrice != null && rules.floorPrice > 0 ? Math.min(rules.floorPrice, price) : 0;
  return Math.max(byPct, floor);
}

/** Check the owner's numbers before saving. Returns an error sentence, or "" when fine. */
export function checkRules(price: number, r: SalesRules): string {
  if (r.floorPrice != null) {
    if (!Number.isFinite(r.floorPrice) || r.floorPrice < 1) return "Lowest price must be a number above zero, or left empty.";
    if (r.floorPrice > price) return "Lowest price cannot be higher than the price shoppers see.";
  }
  if (r.maxDiscountPct != null) {
    if (!Number.isFinite(r.maxDiscountPct) || r.maxDiscountPct < 0) return "Max discount must be 0 or more, or left empty.";
    if (r.maxDiscountPct > MAX_DISCOUNT_CAP) return `Max discount can be at most ${MAX_DISCOUNT_CAP}%.`;
  }
  return "";
}

export type ReadyCheck = { label: string; done: boolean; /** false: nice to have, the store default covers it */ required: boolean };

/**
 * Is this piece ready for the assistant to offer? Everything a shopper might ask about must be there.
 * The assistant only offers live pieces that pass every required check.
 */
export function sellChecks(p: Pick<Product, "media" | "name" | "price" | "colour" | "weave" | "occasion" | "description" | "details">, rules: SalesRules | null): ReadyCheck[] {
  const d = p.details ?? {};
  return [
    { label: "Photos", required: true, done: p.media.length > 0 },
    { label: "Name and price", required: true, done: Boolean(p.name.trim()) && p.price > 0 },
    { label: "Details", required: true, done: Boolean(p.colour && p.weave && p.occasion.length) },
    { label: "Description", required: true, done: p.description.trim().length >= 60 },
    { label: "Selling details", required: true, done: Boolean((d.bestFor?.length ?? 0) > 0 && (d.motif || d.border || d.zari)) },
    { label: "Bargain limit", required: false, done: Boolean(rules && (rules.floorPrice != null || rules.maxDiscountPct != null)) },
  ];
}

/** True when the assistant may offer this piece to shoppers. */
export const sellReady = (checks: ReadyCheck[]) => checks.every((c) => c.done || !c.required);
