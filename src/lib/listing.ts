// Shared listing rules for the dashboard (used by quick-add and by saving).
import { bestFor } from "@/config/site";
import type { Media, Product, SellDetails } from "./types";

/** Fibre and craft claims allowed only on pieces the owner has marked as Silk Mark certified. */
export const BANNED = /pure\s+silk|handloom|hand\s*woven|silk\s*mark/i;

/** Services the store does not offer, ever: it sells unstitched fabric only. */
export const NOT_OFFERED = /ready[\s-]*to[\s-]*wear|ready[\s-]*made|stitching|tailoring|home\s*trial/i;

const FALLBACK_PRICE: Record<string, number> = { saree: 6900, anarkali: 6400, suit_set: 4800, suit_fabric: 3400, dupatta: 1450 };

/** Starting price for a new piece: the middle price of what is already in that category. */
export function defaultPrice(all: Product[], category: string) {
  const prices = all.filter((p) => p.category === category).map((p) => p.price).sort((a, b) => a - b);
  return prices.length ? prices[Math.floor(prices.length / 2)] : FALLBACK_PRICE[category] ?? 4900;
}

/** Used when AI is off or could not read the photo. The owner fills in the blanks. */
export function fallbackDraft(m: Media) {
  const tall = m.height > m.width * 1.2;
  return {
    name: tall ? "New saree" : "New piece",
    category: tall ? "saree" : "suit_fabric",
    colour: "",
    colourHex: "#888888",
    colourFamily: "neutral",
    weave: "Zari motifs",
    occasion: ["festive"],
    description: "A Banarasi piece from this week's drop, photographed in full. Details to follow.",
    onModel: tall,
  };
}

const short = (v: unknown, n: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);

/**
 * Tidy selling details from the AI or the editor: trim lengths, keep only known "best for" options,
 * and drop any line with a fibre claim or a service we do not offer (the owner can still write
 * silk wording on Silk Mark pieces through the description).
 */
export function cleanDetails(raw: Partial<Record<keyof SellDetails, unknown>>, silkMark = false): SellDetails {
  const ok = (t: string) => t && (silkMark || !BANNED.test(t)) && !NOT_OFFERED.test(t) ? t : "";
  const d: SellDetails = {
    zari: ok(short(raw.zari, 60)),
    motif: ok(short(raw.motif, 60)),
    border: ok(short(raw.border, 80)),
    pallu: ok(short(raw.pallu, 80)),
    bestFor: (Array.isArray(raw.bestFor) ? raw.bestFor : []).map(String).filter((b) => bestFor.some((x) => x.slug === b)).slice(0, 4),
    styling: ok(short(raw.styling, 240)),
    suits: ok(short(raw.suits, 160)),
    fabric: ok(short(raw.fabric, 60)),
    blouse: ok(short(raw.blouse, 80)),
  };
  // Leave out empty fields so the stored JSON stays small.
  return Object.fromEntries(Object.entries(d).filter(([, v]) => (Array.isArray(v) ? v.length : v))) as SellDetails;
}
