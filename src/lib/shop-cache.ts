// What shoppers see, served from a shared cache so a tap on a piece never waits on the database.
// The database sits in Seoul and the site's servers in the US, so every uncached read costs a world trip.
// The list is cached for at most a minute and is refreshed the moment the owner adds, edits, deletes
// or sells a piece (store.ts calls refreshShop). Admin, checkout and the WhatsApp assistant still read
// the database directly, so stock is always exact when an order is placed.
import "server-only";
import { unstable_cache } from "next/cache";
import { listProducts, listWeavers, SHOP_TAG } from "./store";
import type { Product, Weaver } from "./types";

const cachedAll = unstable_cache(() => listProducts({ includeHidden: true }), ["shop-products-v1"], { revalidate: 60, tags: [SHOP_TAG] });

/** Every piece, drafts included (callers filter). One cached read shared by every shopper. */
async function all(): Promise<Product[]> {
  try {
    return await cachedAll();
  } catch {
    // The cache is a speed-up, never a point of failure.
    return listProducts({ includeHidden: true });
  }
}

/** Pieces on sale: live and in stock. */
export async function shopProducts(): Promise<Product[]> {
  return (await all()).filter((p) => p.status === "live" && p.stock > 0);
}

/** One piece by code, from the same cached list. */
export async function shopProduct(code: string): Promise<Product | null> {
  return (await all()).find((p) => p.code === code) ?? null;
}

const cachedWeavers = unstable_cache(() => listWeavers(), ["shop-weavers-v1"], { revalidate: 3600, tags: [SHOP_TAG] });
/** Weaver stories rarely change: cached for an hour. */
export async function shopWeavers(): Promise<Weaver[]> {
  try { return await cachedWeavers(); } catch { return listWeavers(); }
}
