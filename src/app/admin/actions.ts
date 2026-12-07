"use server";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { markPaid, nextStatus, statusTemplate } from "@/lib/orders";
import { endSession, requireAdmin, safeEqual, startSession } from "@/lib/session";
import * as store from "@/lib/store";
import { categories, colourFamilies, occasions } from "@/config/site";
import { BANNED, NOT_OFFERED, cleanDetails } from "@/lib/listing";
import { MAX_DISCOUNT_CAP, checkRules } from "@/lib/bargain";
import type { Category, ProductStatus, SalesRules, SellDetails } from "@/lib/types";

/** Turn a database failure into a sentence the owner can act on. */
function saveError(err: unknown): { error: string } {
  console.error("Admin save failed:", err);
  const m = String((err as Error)?.message || err);
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|network/i.test(m)) {
    return { error: "Could not reach the database. Nothing was saved. Check that the Supabase project is running, then try again." };
  }
  return { error: "Could not save just now. Nothing was changed. Please try again." };
}

// ---- login ----
const attempts = new Map<string, { n: number; until: number }>();

export async function login(_: { error: string } | null, form: FormData): Promise<{ error: string }> {
  const ip = (await headers()).get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  const a = attempts.get(ip);
  if (a && a.n >= 5 && Date.now() < a.until) return { error: "Too many attempts. Please wait 10 minutes and try again." };
  const fail = (msg: string) => {
    attempts.set(ip, { n: (a && Date.now() < a.until ? a.n : 0) + 1, until: Date.now() + 10 * 60 * 1000 });
    return { error: msg };
  };
  const password = String(form.get("password") || "");

  // One owner password (ADMIN_PASSWORD), with or without Supabase. Failed tries are rate-limited above.
  const expected = process.env.ADMIN_PASSWORD || process.env.ADMIN_DEMO_PASSWORD || "";
  if (!expected) return { error: "ADMIN_PASSWORD is not set." };
  if (!safeEqual(password, expected)) return fail("Wrong password.");
  const who = "owner";
  attempts.delete(ip);
  await startSession(who);
  await store.audit(who, "admin.login", "");
  // Signing in from the sales assistant app goes straight back to it.
  redirect(form.get("next") === "/assistant" ? "/assistant" : "/admin");
}

export async function logout() {
  await endSession();
  redirect("/admin/login");
}

// ---- orders ----
export async function advanceOrder(form: FormData) {
  const who = await requireAdmin();
  const id = String(form.get("id"));
  const order = await store.getOrder(id);
  const next = order && nextStatus[order.status];
  if (!order || !next) return;
  const patch: Parameters<typeof store.updateOrder>[1] = { status: next };
  if (next === "delivered" && order.paymentStatus === "cod_due") patch.paymentStatus = "paid";
  await store.updateOrder(id, patch);
  const tpl = statusTemplate[next];
  await store.audit(who, "order." + next, `${id}${tpl ? ` · WhatsApp template "${tpl}" will send once the WhatsApp layer is live` : ""}${next === "packed" ? " · courier booking starts with Shiprocket in Phase 3" : ""}`);
  revalidatePath("/admin", "layout");
}

export async function cancelOrder(form: FormData) {
  const who = await requireAdmin();
  const id = String(form.get("id"));
  const order = await store.getOrder(id);
  if (!order || !["new", "packed", "pending_payment"].includes(order.status)) return;
  if (order.stockTaken) {
    // give the pieces back to stock
    for (const i of order.items) {
      const p = await store.getProduct(i.code);
      if (p) await store.updateProduct(i.code, { stock: p.stock + i.qty, status: p.status === "sold_out" ? "live" : p.status });
    }
  }
  await store.updateOrder(id, { status: "cancelled", stockTaken: false });
  await store.audit(who, "order.cancelled", `${id}${order.paymentStatus === "paid" ? " · PAID: refund needed" : ""}`);
  revalidatePath("/", "layout");
}

/** The owner confirms a payment received outside the website (UPI on WhatsApp). Takes the stock and moves the order to New. */
export async function markOrderPaid(form: FormData) {
  const who = await requireAdmin();
  const id = String(form.get("id"));
  const order = await store.getOrder(id);
  if (!order || order.status !== "pending_payment") return;
  const r = await markPaid(order, `MANUAL-${Date.now()}`, "manual");
  await store.audit(who, "order.marked_paid", `${id} ₹${order.total}${r === "no_stock" ? " · piece already sold, refund needed" : ""}`);
  revalidatePath("/", "layout");
}

// ---- products ----

export async function saveProduct(form: FormData) {
  const who = await requireAdmin();
  const code = String(form.get("code"));
  const name = String(form.get("name") || "").trim().slice(0, 80);
  const description = String(form.get("description") || "").trim().slice(0, 1200);
  const price = Math.floor(Number(form.get("price")));
  const stock = Math.floor(Number(form.get("stock")));
  const silkMark = form.get("silkMark") === "on";
  const featured = form.get("featured") === "on";
  let status = String(form.get("status")) as ProductStatus;

  const back = (error: string) => redirect(`/admin/products?edit=${code}&error=${encodeURIComponent(error)}#p-${code}`);
  if (!name) back("Name cannot be empty.");
  if (!Number.isFinite(price) || price < 1) back("Price must be a number above zero.");
  if (!Number.isFinite(stock) || stock < 0) back("Stock cannot be negative.");
  if (!["draft", "live", "sold_out"].includes(status)) back("Unknown status.");
  // Compliance: silk and handloom claims are allowed only on pieces the owner has marked as Silk Mark.
  if (!silkMark && BANNED.test(`${name} ${description}`)) {
    back('The words "pure silk", "handloom" and "Silk Mark" can be used only when Silk Mark is ticked for this piece.');
  }
  if (NOT_OFFERED.test(`${name} ${description}`)) back("We sell unstitched fabric only: remove ready-to-wear, stitching or trial wording.");
  if (stock === 0 && status === "live") status = "sold_out";
  if (stock > 0 && status === "sold_out") status = "live";

  await store.updateProduct(code, { name, description, price, stock, silkMark, featured, status });
  await store.audit(who, "product.updated", `${code} ₹${price} stock ${stock} ${status}${silkMark ? " silk-mark" : ""}`);
  revalidatePath("/", "layout");
  redirect(`/admin/products?saved=${code}#p-${code}`);
}

// ---- trials ----
export async function setTrialStatus(form: FormData) {
  const who = await requireAdmin();
  const id = String(form.get("id"));
  const status = String(form.get("status"));
  if (status !== "done" && status !== "cancelled" && status !== "booked") return;
  await store.updateTrial(id, status);
  await store.audit(who, "trial." + status, id);
  revalidatePath("/admin", "layout");
}

// ---- quick edit / publish (called straight from the dashboard cards, no page reload) ----
export type QuickFields = {
  name: string; price: number; stock: number; category: string; colour: string; colourHex: string; colourFamily: string;
  weave: string; occasion: string[]; description: string; featured: boolean; silkMark: boolean; status: ProductStatus;
  /** Left out by older editors: then the saved details are kept as they are. */
  details?: SellDetails;
  /** Private: never shown to shoppers. Left out when not loaded yet, so a save never wipes them. */
  rules?: SalesRules;
};

/** Load the private selling rules for one piece, plus the store default. Admin only. */
export async function getSalesInfo(code: string): Promise<{ rules: SalesRules; defaultPct: number } | { error: string }> {
  await requireAdmin();
  try {
    const [rules, defaultPct] = await Promise.all([store.getSalesRules(String(code)), store.getDefaultDiscount()]);
    return { rules, defaultPct };
  } catch (err) {
    return saveError(err);
  }
}

/** Change the store-wide bargaining default (used for pieces with no limit of their own). */
export async function saveDefaultDiscount(pct: number): Promise<{ ok: true; pct: number } | { error: string }> {
  const who = await requireAdmin();
  const n = Math.floor(Number(pct));
  if (!Number.isFinite(n) || n < 0 || n > MAX_DISCOUNT_CAP) return { error: `Pick a number from 0 to ${MAX_DISCOUNT_CAP}.` };
  try {
    await store.setDefaultDiscount(n);
    await store.audit(who, "rules.default_discount", `${n}%`);
    return { ok: true, pct: n };
  } catch (err) {
    return saveError(err);
  }
}

export async function quickSave(code: string, f: QuickFields): Promise<{ ok: true; status: ProductStatus } | { error: string }> {
  const who = await requireAdmin();
  try {
    return await quickSaveInner(who, code, f);
  } catch (err) {
    return saveError(err);
  }
}

async function quickSaveInner(who: string, code: string, f: QuickFields): Promise<{ ok: true; status: ProductStatus } | { error: string }> {
  const p = await store.getProduct(String(code));
  if (!p) return { error: "This piece no longer exists." };
  const name = String(f.name || "").trim().slice(0, 80);
  const description = String(f.description || "").trim().slice(0, 1200);
  const price = Math.floor(Number(f.price));
  const stock = Math.floor(Number(f.stock));
  if (!name) return { error: "Give the piece a name." };
  if (!Number.isFinite(price) || price < 1) return { error: "Add a price." };
  if (!Number.isFinite(stock) || stock < 0) return { error: "Stock cannot be negative." };
  if (!categories.some((c) => c.slug === f.category)) return { error: "Pick a category." };
  if (!["draft", "live", "sold_out"].includes(f.status)) return { error: "Unknown status." };
  if (!f.silkMark && BANNED.test(`${name} ${description}`)) {
    return { error: 'Remove "pure silk", "handloom" or "Silk Mark" from the text, or tick Silk Mark if this piece is certified.' };
  }
  if (NOT_OFFERED.test(`${name} ${description}`)) return { error: "We sell unstitched fabric only. Remove ready-to-wear, stitching or trial wording." };

  // Selling details and private rules. The assistant repeats these to shoppers, so the same wording rules apply.
  const raw = f.details ?? {};
  const detailText = [raw.zari, raw.motif, raw.border, raw.pallu, raw.styling, raw.suits, raw.fabric, raw.blouse].filter(Boolean).join(" ");
  const salesNotes = String(f.rules?.salesNotes ?? "").trim().slice(0, 600);
  if (!f.silkMark && BANNED.test(`${detailText} ${salesNotes}`)) {
    return { error: 'Selling details and sales notes cannot say "pure silk", "handloom" or "Silk Mark" unless Silk Mark is ticked.' };
  }
  if (NOT_OFFERED.test(`${detailText} ${salesNotes}`)) return { error: "Selling details and sales notes cannot offer stitching, ready-to-wear or trials." };
  const num = (v: unknown) => (v === null || v === undefined || v === "" ? null : Math.floor(Number(v)));
  const rules: SalesRules = { floorPrice: num(f.rules?.floorPrice), maxDiscountPct: num(f.rules?.maxDiscountPct), salesNotes };
  const ruleError = f.rules ? checkRules(price, rules) : "";
  if (ruleError) return { error: ruleError };
  const details = cleanDetails(raw, Boolean(f.silkMark));

  let status = f.status;
  if (stock === 0 && status === "live") status = "sold_out";
  if (stock > 0 && status === "sold_out") status = "live";
  await store.updateProduct(p.code, {
    name, description, price, stock, status, featured: Boolean(f.featured), silkMark: Boolean(f.silkMark),
    category: f.category as Category,
    colour: String(f.colour || "").trim().slice(0, 40),
    colourHex: /^#[0-9a-f]{6}$/i.test(f.colourHex) ? f.colourHex : p.colourHex,
    colourFamily: colourFamilies.some((c) => c.slug === f.colourFamily) ? f.colourFamily : p.colourFamily,
    weave: String(f.weave || "").trim().slice(0, 40),
    occasion: (Array.isArray(f.occasion) ? f.occasion : []).filter((o) => occasions.some((x) => x.slug === o)).slice(0, 4),
    ...(f.details ? { details } : {}),
  });
  if (f.rules) await store.setSalesRules(p.code, rules);
  await store.audit(who, p.status !== "live" && status === "live" ? "product.published" : "product.updated", `${p.code} ₹${price} stock ${stock} ${status}`);
  revalidatePath("/", "layout");
  return { ok: true, status };
}

/** Reorder or remove a piece's photos. `urls` is the new order; the first photo becomes the cover. */
export async function savePhotos(code: string, urls: string[]): Promise<{ ok: true } | { error: string }> {
  const who = await requireAdmin();
  try {
    return await savePhotosInner(who, code, urls);
  } catch (err) {
    return saveError(err);
  }
}

async function savePhotosInner(who: string, code: string, urls: string[]): Promise<{ ok: true } | { error: string }> {
  const p = await store.getProduct(String(code));
  if (!p) return { error: "This piece no longer exists." };
  const byUrl = new Map(p.media.map((m) => [m.url, m]));
  const next = [...new Set(urls)].map((u) => byUrl.get(u)).filter((m): m is NonNullable<typeof m> => Boolean(m));
  if (!next.length) return { error: "Keep at least one photo." };
  await store.setProductMedia(p.code, next);
  await store.audit(who, "product.photos", `${p.code} ${next.length} photos`);
  revalidatePath("/", "layout");
  return { ok: true };
}

/** Permanently delete a piece. Pieces that appear in any order are kept (hide them instead) so order history stays intact. */
export async function deletePiece(code: string): Promise<{ ok: true } | { error: string }> {
  const who = await requireAdmin();
  try {
    const p = await store.getProduct(String(code));
    if (!p) return { ok: true };
    if (await store.productInOrders(p.code)) {
      return { error: "This piece is in a past order, so it is kept for your records. Use Hide from store instead." };
    }
    await store.deleteProduct(p.code);
    await store.audit(who, "product.deleted", `${p.code} ${p.name}`);
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (err) {
    return saveError(err);
  }
}
