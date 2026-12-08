// Bargaining limits. Pure functions, shared by the dashboard and the WhatsApp assistant.
import type { Product, SalesRules } from "./types";

/** The most the assistant may ever take off a piece, whatever else is set. */
export const MAX_DISCOUNT_CAP = 20;
/** Offers move in whole hundreds, the way a shopkeeper talks: ₹6,500, then ₹6,200, never ₹6,210. */
const STEP = 100;
const up = (n: number) => Math.ceil(n / STEP) * STEP;
const near = (n: number) => Math.round(n / STEP) * STEP;

export const emptyRules = (): SalesRules => ({ floorPrice: null, maxDiscountPct: null, salesNotes: "" });

/**
 * The lowest price the assistant may agree to for this piece.
 * Both limits apply, so the stricter one (the higher price) wins:
 * a floor of ₹9,000 and a 20% cap on ₹10,000 means it stops at ₹9,000.
 */
export function lowestPrice(price: number, rules: SalesRules, defaultPct: number): number {
  const pct = Math.min(MAX_DISCOUNT_CAP, Math.max(0, rules.maxDiscountPct ?? defaultPct));
  // Rounded up to a whole hundred, so the last price is a clean figure and never more than the cap off.
  const byPct = Math.min(price, up((price * (100 - pct)) / 100));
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

/** Offer ladder, as a share of the room between the listed and the lowest price. Four steps, then it holds. */
const LADDER = [0.3, 0.55, 0.8, 1];

/**
 * What may the assistant offer now? Every price it returns is a whole hundred (or the lowest price itself).
 * `lowest` comes from lowestPrice(). `prev` is the last offer made in this chat for this piece.
 * `ask` is a number the customer proposed, if any.
 */
export function haggle(price: number, lowest: number, prev: Offer | undefined, ask?: number): Haggle {
  const floor = Math.min(price, Math.max(1, lowest));
  const room = price - floor;
  const at = Math.min(price, prev?.price ?? price);
  const step = prev?.step ?? 0;
  if (room <= 0) return { decision: "fixed", price, step: 0 };
  if (at <= floor) return { decision: "final", price: floor, step: LADDER.length };

  // The customer named a price we can live with.
  if (ask !== undefined && Number.isFinite(ask) && ask >= floor) {
    const theirs = Math.round(ask);
    // Close enough, or we have already moved twice: shake hands on their number.
    if (theirs >= at - STEP || step >= 2) return { decision: "accept", price: Math.min(at, theirs), step: Math.max(step, 1) };
    // Otherwise meet them partway, like a shopkeeper would, and let them come up a little.
    const middle = Math.max(theirs + STEP, near((at + theirs) / 2));
    if (middle >= at) return { decision: "accept", price: Math.min(at, theirs), step: Math.max(step, 1) };
    return { decision: "offer", price: middle, step: step + 1 };
  }

  // No number from them, or one below what we can do: take the next step down the ladder.
  if (step >= LADDER.length) return { decision: "final", price: Math.max(floor, at), step };
  const next = step + 1;
  let offer = Math.max(floor, near(price - room * LADDER[step]));
  if (offer >= at) offer = Math.max(floor, at - STEP);
  if (offer - floor < STEP) offer = floor;
  return { decision: offer <= floor ? "final" : "offer", price: offer, step: offer <= floor ? LADDER.length : next };
}
