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

// ---------- bargaining ladder ----------
// The assistant never sees the lowest price. It asks this function what it may offer next,
// and the answer is the only discount it is allowed to say. Three steps, then it holds.

export type Offer = { price: number; step: number; at: string };
export type Haggle = {
  /** fixed: no room on this piece · offer: a new, lower price · accept: take the customer's number · final: already at the last price */
  decision: "fixed" | "offer" | "accept" | "final";
  /** The price the assistant may now quote. Never below the lowest price. */
  price: number;
  step: number;
};

const OFFER_LIFE_MS = 48 * 60 * 60 * 1000;
/** An earlier offer still stands for 48 hours; after that the piece is back at its listed price. */
export const liveOffer = (o: Offer | undefined, now = Date.now()) => (o && now - new Date(o.at).getTime() < OFFER_LIFE_MS ? o : undefined);

/** Round a rupee amount to a tidy figure (nearest ₹50) without ever going under `min`. */
function tidy(n: number, min: number) {
  const r = Math.round(n / 50) * 50;
  return Math.max(min, r);
}

/**
 * What may the assistant offer now?
 * `lowest` comes from lowestPrice(). `prev` is the last offer made in this chat for this piece.
 * `ask` is a number the customer proposed, if any.
 */
export function haggle(price: number, lowest: number, prev: Offer | undefined, ask?: number): Haggle {
  const floor = Math.min(price, Math.max(1, lowest));
  const room = price - floor;
  const at = prev?.price ?? price;
  const step = prev?.step ?? 0;
  if (room <= 0) return { decision: "fixed", price, step: 0 };

  // The customer named a price we can live with: take it, and never go lower than what they offered.
  if (ask !== undefined && Number.isFinite(ask) && ask >= floor) {
    const agreed = Math.min(at, Math.round(ask));
    return { decision: "accept", price: agreed, step: Math.max(step, 1) };
  }
  if (step >= 3 || at <= floor) return { decision: "final", price: Math.max(floor, Math.min(at, price)), step: 3 };

  // Give a little each time: about 40% of the room, then 75%, then the last price.
  const next = step + 1;
  const share = next === 1 ? 0.4 : next === 2 ? 0.75 : 1;
  let offer = next >= 3 || room < 150 ? floor : tidy(price - room * share, floor);
  if (offer >= at) offer = floor; // rounding left no movement: go straight to the last price
  return { decision: offer <= floor ? "final" : "offer", price: offer, step: offer <= floor ? 3 : next };
}
