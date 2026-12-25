// The WhatsApp sales assistant: reads the chat, thinks with Claude, and acts through a small set of tools.
// Every tool is checked in code. The model never sees a floor price and can never create an order below one.
import { campaignTap } from "./campaign-buttons";
import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { bestFor, categories, colourFamilies, delivery, occasions, site } from "@/config/site";
import { catalogueIndex, systemPrompt } from "./agent-prompt";
import { haggle, liveOffer, lowestPrice, sellChecks, sellReady } from "./bargain";
import * as chat from "./chat-store";
import { inr, mediaSrc, stockLabel } from "./format";
import { BANNED, NOT_OFFERED } from "./listing";
import { newOrderId } from "./orders";
import { shippingFee } from "./pricing";
import { paymentMode } from "./razorpay";
import { productHref, shareImage } from "./seo";
import * as store from "./store";
import type { ChatMessage, ChatState, Conversation, Order, OrderItem, Product, SalesRules } from "./types";
import { fetchMedia, WaError, type Transport } from "./wa";

export const agentEnabled = Boolean(process.env.ANTHROPIC_API_KEY);
const MODEL = process.env.WHATSAPP_AI_MODEL || "claude-opus-5-5";
/** How hard the assistant thinks before each reply. Lower answers faster; the price rules are enforced in code either way. */
const EFFORT = ((process.env.WHATSAPP_AI_EFFORT || "").match(/^(low|medium|high)$/)?.[0] ?? "medium") as "low" | "medium" | "high";
const MAX_STEPS = 7;
const HISTORY = 40;

let _client: Anthropic | null = null;
const client = () => (_client ??= new Anthropic({ timeout: 50_000, maxRetries: 1 }));

// ---------- tools the model can call ----------
const enumOf = (xs: readonly { slug: string }[]) => xs.map((x) => x.slug);
const TOOLS: Anthropic.Tool[] = [
  {
    name: "send_message",
    description: "Send one WhatsApp text message to the customer. This is the ONLY way your words reach them: anything you write outside this tool is a private note that nobody reads. Call it for every reply. To introduce cards, call send_message, then show_pieces, then send_message again for your closing line, all in one go.",
    input_schema: {
      type: "object",
      properties: { text: { type: "string", description: "What you say, in the customer's language. A blank line between two thoughts sends them as separate WhatsApp bubbles, the way people text. One to three bubbles, each one or two short lines." } },
      required: ["text"],
    },
  },
  {
    name: "find_pieces",
    description: "Look up pieces that are live and in stock, with full selling details, the owner's notes and any special price already agreed in this chat. Use it before recommending or describing a piece. Pass codes to read specific pieces, or filters to search. Returns at most 8.",
    input_schema: {
      type: "object",
      properties: {
        codes: { type: "array", items: { type: "string" }, description: "Exact product codes to read, e.g. ['1041']" },
        query: { type: "string", description: "Free words to match: colour, motif, name, e.g. 'rani pink peacock'" },
        category: { type: "string", enum: enumOf(categories) },
        colour_family: { type: "string", enum: colourFamilies.map((c) => c.slug) },
        best_for: { type: "string", enum: [...enumOf(bestFor), ...enumOf(occasions)], description: "Who or what it is for" },
        min_price: { type: "number" },
        max_price: { type: "number", description: "The customer's budget in rupees" },
      },
    },
  },
  {
    name: "show_pieces",
    description: "Send product cards to the customer: each card is the photo, name, price and two buttons (buy, more photos). Use for one to three pieces at a time. Send a short, casual introduction with send_message just before it. The cards always arrive before your next message.",
    input_schema: {
      type: "object",
      properties: {
        pieces: {
          type: "array", minItems: 1, maxItems: 3,
          items: {
            type: "object",
            properties: {
              code: { type: "string" },
              pitch: { type: "string", description: "One honest line, in the customer's language, on why this piece suits them. Under 140 characters. No price." },
            },
            required: ["code", "pitch"],
          },
        },
        buy_label: { type: "string", description: "Buy button text in the customer's language, at most 20 characters, e.g. 'Buy this', 'यह लेना है'" },
        photos_label: { type: "string", description: "More-photos button text in the customer's language, at most 20 characters" },
      },
      required: ["pieces"],
    },
  },
  {
    name: "send_photos",
    description: "Send the other photos of one piece (up to four). Use when the customer asks to see more of a piece.",
    input_schema: { type: "object", properties: { code: { type: "string" } }, required: ["code"] },
  },
  {
    name: "price_check",
    description: "Ask what price you may offer on a piece. Call this only when the customer asks for a discount, a better price, or says it is too expensive. It returns the one price you may quote now. Call it again each time they push.",
    input_schema: {
      type: "object",
      properties: {
        code: { type: "string" },
        customer_offer: { type: "number", description: "The price in rupees the customer proposed, if they named one" },
      },
      required: ["code"],
    },
  },
  {
    name: "place_order",
    description: "Create the order after the customer has clearly confirmed the summary. Prices are taken from the catalogue and from price_check, not from you.",
    input_schema: {
      type: "object",
      properties: {
        items: { type: "array", minItems: 1, maxItems: 6, items: { type: "object", properties: { code: { type: "string" }, qty: { type: "integer", minimum: 1 } }, required: ["code"] } },
        name: { type: "string", description: "Customer's full name" },
        address: { type: "string", description: "House or flat, street, area" },
        city: { type: "string" },
        pincode: { type: "string", description: "6-digit Indian pincode" },
        confirmed: { type: "boolean", description: "true only if the customer said yes to the order summary" },
      },
      required: ["items", "name", "address", "city", "pincode", "confirmed"],
    },
  },
  {
    name: "call_owner",
    description: "Tell the store owner this chat needs a person. With stop_assistant=true you stop replying and the owner takes over; with false you flag it and keep helping.",
    input_schema: {
      type: "object",
      properties: {
        reason: { type: "string", enum: ["complaint", "return_or_refund", "payment_problem", "bulk_order", "fabric_question", "video_or_more_photos", "custom_request", "wants_human", "ships_abroad", "other"] },
        note: { type: "string", description: "One or two lines in English for the owner: what the customer needs" },
        stop_assistant: { type: "boolean" },
      },
      required: ["reason", "note", "stop_assistant"],
    },
  },
];

// ---------- what the assistant can sell ----------
/** Live, in stock, with a photo. Featured and fully described pieces first, then newest. */
export function sellable(all: Product[], rules: Record<string, SalesRules>): Product[] {
  const ready = (p: Product) => sellReady(sellChecks(p, rules[p.code] ?? null));
  return all
    .filter((p) => p.status === "live" && p.stock > 0 && p.media.length > 0)
    .sort((a, b) => Number(b.featured) - Number(a.featured) || Number(ready(b)) - Number(ready(a)) || (b.createdAt ?? "").localeCompare(a.createdAt ?? "") || b.code.localeCompare(a.code));
}

type Ctx = {
  convo: Conversation;
  transport: Transport;
  products: Product[];
  rules: Record<string, SalesRules>;
  defaultPct: number;
  state: ChatState;
  /** true once the assistant has handed the chat to the owner in this run */
  stopped: boolean;
  /** How many messages (text, cards, photos) reached the customer in this run. */
  delivered: number;
  /** WhatsApp's own words when it refused a message in this run: stop at once, do not keep trying. */
  sendError?: string;
  lastSaid?: string;
  /** WhatsApp id of the last card or photo sent: the next message waits until it has reached the phone. */
  lastMedia?: string;
  /** When the last real message left, so bubbles are spaced like a person typing. */
  lastSentAt?: number;
  /** The owner took the chat over mid-reply: stop at once, quietly. */
  halted?: boolean;
  /** The assistant's recent texts in this chat, so it never sends the same reply twice in other words. */
  recent: string[];
};

const byCode = (c: Ctx, code: unknown) => c.products.find((p) => p.code === String(code ?? "").replace(/\D/g, ""));
const standing = (c: Ctx, code: string) => liveOffer(c.state.offers?.[code]);
/** The price this customer pays for a piece right now: an agreed special price, or the listed one. */
const priceFor = (c: Ctx, p: Product) => Math.min(p.price, standing(c, p.code)?.price ?? p.price);
const photoLink = (p: Product, i = 0) => shareImage(mediaSrc(p.media[i], 1200), 1200);

/** Send something through WhatsApp and keep a copy for the inbox. A failed send is recorded, never thrown. */
async function send(c: Ctx, kind: ChatMessage["kind"], body: string, meta: Record<string, unknown>, go: () => Promise<string>) {
  let id = "", status = "sent";
  // The owner may have stepped in while this reply was being written: never talk over them.
  if (!c.convo.phone.startsWith("sim:")) {
    const now = await chat.getConversation(c.convo.id).catch(() => null);
    if (now && now.status !== "ai") { c.halted = true; return false; }
  }
  await keepOrder(c, kind, body);
  try {
    id = await go();
    if (id) {
      c.lastSentAt = Date.now();
      c.lastMedia = kind === "card" || kind === "image" ? id : undefined;
    }
  } catch (e) {
    status = "failed";
    meta = { ...meta, error: e instanceof WaError ? e.message : "Could not send" };
    console.error("WhatsApp send failed:", e);
    c.sendError = whyNotSent(e);
  }
  await chat.addMessage({ conversationId: c.convo.id, direction: "out", sender: "ai", kind, body, meta, waMessageId: id || undefined, status });
  if (status === "sent") c.delivered++;
  return status === "sent";
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/**
 * WhatsApp does not promise order: a card has to fetch its photo, so a text sent right after it often lands first.
 * Before the next message, wait until the last card or photo is on the phone (or a few seconds, if the phone is offline).
 * Text bubbles also get a short typing gap, so a reply arrives the way a person sends it.
 */
async function keepOrder(c: Ctx, kind: ChatMessage["kind"], body: string) {
  if (c.lastMedia) {
    const id = c.lastMedia;
    c.lastMedia = undefined;
    const until = Date.now() + 5000;
    while (Date.now() < until) {
      const s = await chat.messageStatus(id).catch(() => "");
      if (s === "delivered" || s === "read" || s === "failed") break;
      await sleep(350);
    }
  }
  if (c.lastSentAt && kind === "text") {
    const gap = Math.min(600 + body.length * 12, 1800) - (Date.now() - c.lastSentAt);
    if (gap > 0) await sleep(gap);
  }
}
/** WhatsApp's refusal, in words the owner can act on. */
function whyNotSent(e: unknown) {
  if (!(e instanceof WaError)) return "WhatsApp could not be reached";
  if (e.code === 190 || /token|session|oauth|signature/i.test(e.message)) return "the WhatsApp token in Netlify is not valid (replace WHATSAPP_TOKEN)";
  if (e.code === 131047 || /24 hours|re-engage/i.test(e.message)) return "more than 24 hours since the customer last wrote";
  if (e.code === 131030 || /allowed list|recipient phone number not in/i.test(e.message)) return "this number is not allowed yet (app still in test setup)";
  return `WhatsApp said: ${e.message}`.slice(0, 200);
}
const say = (c: Ctx, text: string) => send(c, "text", text, {}, () => c.transport.text(c.convo.phone, text));
const note = (c: Ctx, text: string) =>
  chat.addMessage({ conversationId: c.convo.id, direction: "out", sender: "system", kind: "note", body: text });

// ---------- tool implementations ----------
function detailsForModel(p: Product) {
  const { blouse, ...rest } = p.details ?? {};
  return { ...rest, ...(blouse ? { blouse_piece: blouse } : {}) };
}
function describe(c: Ctx, p: Product) {
  const r = c.rules[p.code];
  const offer = standing(c, p.code);
  return {
    code: p.code, name: p.name, type: categories.find((x) => x.slug === p.category)?.singular ?? p.category,
    colour: p.colour, weave: p.weave, price: p.price, ...(offer && offer.price < p.price ? { special_price_agreed_in_this_chat: offer.price } : {}),
    stock: stockLabel(p.stock), silk_mark: p.silkMark, occasions: p.occasion, ...detailsForModel(p),
    description: p.description.slice(0, 400), photos: p.media.length,
    ...(r?.salesNotes ? { owner_notes: r.salesNotes } : {}),
    link: new URL(productHref(p), site.url).toString(),
  };
}

function findPieces(c: Ctx, i: Record<string, unknown>) {
  const codes = Array.isArray(i.codes) ? i.codes.map((x) => String(x).replace(/\D/g, "")) : [];
  if (codes.length) {
    const found = codes.map((code) => byCode(c, code)).filter((p): p is Product => Boolean(p));
    const missing = codes.filter((code) => !byCode(c, code));
    return { pieces: found.slice(0, 8).map((p) => describe(c, p)), ...(missing.length ? { not_available: missing } : {}) };
  }
  const words = String(i.query ?? "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1);
  const min = Number(i.min_price) || 0, max = Number(i.max_price) || Infinity;
  const tag = String(i.best_for ?? "");
  const scored = c.products.map((p, rank) => {
    if (i.category && p.category !== i.category) return null;
    if (i.colour_family && p.colourFamily !== i.colour_family) return null;
    const price = priceFor(c, p);
    if (price < min || price > max) return null;
    const hay = [p.name, p.colour, p.colourFamily, p.weave, p.description, p.category.replace("_", " "), ...Object.values(p.details ?? {}).flat(), c.rules[p.code]?.salesNotes ?? ""].join(" ").toLowerCase();
    const hits = words.filter((w) => hay.includes(w)).length;
    if (words.length && !hits) return null;
    const tagged = tag ? Number((p.details?.bestFor ?? []).includes(tag) || p.occasion.includes(tag)) : 0;
    return { p, score: hits * 3 + tagged * 4 - rank / 1000 };
  }).filter((x): x is { p: Product; score: number } => Boolean(x)).sort((a, b) => b.score - a.score);
  // A tag is a preference, not a wall: if nothing carries it, still return the closest pieces.
  return scored.length
    ? { pieces: scored.slice(0, 8).map((x) => describe(c, x.p)), total_matching: scored.length }
    : { pieces: [], hint: "Nothing matches all of that. Try fewer filters, a wider budget, or tell the customer honestly and suggest the closest alternatives." };
}

async function showPieces(c: Ctx, i: Record<string, unknown>) {
  const asked = (Array.isArray(i.pieces) ? i.pieces : []).slice(0, 3) as { code?: unknown; pitch?: unknown }[];
  const label = (v: unknown, fallback: string) => { const s = String(v ?? "").trim(); return s && s.length <= 20 ? s : fallback; };
  const buy = label(i.buy_label, "Buy this"), more = label(i.photos_label, "More photos");
  const sent: string[] = [], skipped: string[] = [], withPhotos: string[] = [];
  for (const a of asked) {
    const p = byCode(c, a.code);
    if (!p) { skipped.push(String(a.code)); continue; }
    let pitch = String(a.pitch ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
    // Belt and braces: a card never carries a fibre claim on an uncertified piece, or a service we do not offer.
    if ((!p.silkMark && BANNED.test(pitch)) || NOT_OFFERED.test(pitch)) pitch = "";
    const price = priceFor(c, p);
    const priceLine = price < p.price ? `~${inr(p.price)}~ *${inr(price)}* for you` : `*${inr(p.price)}*`;
    const body = [`*${p.name}*`, `${priceLine} · ${p.colour}${p.weave ? ` · ${p.weave}` : ""}`, ...(pitch ? ["", pitch] : [])].join("\n");
    const footer = `Code ${p.code}${p.stock === 1 ? " · 1 of 1" : ""}`;
    const buttons = [{ id: `buy:${p.code}`, title: buy }, ...(p.media.length > 1 ? [{ id: `photos:${p.code}`, title: more }] : [])];
    const image = photoLink(p);
    const ok = await send(c, "card", body, { code: p.code, image: mediaSrc(p.media[0], 480), footer, buttons: buttons.map((b) => b.title), price },
      () => c.transport.card(c.convo.phone, { image, body, footer, buttons }));
    (ok ? sent : skipped).push(p.code);
    if (ok && p.media.length > 1) withPhotos.push(p.code);
  }
  if (sent.length) {
    c.state = await chat.patchState(c.convo.id, (s) => ({ ...s, shown: [...(s.shown ?? []).filter((x) => !sent.includes(x)), ...sent].slice(-30) }));
  }
  return {
    cards_sent: sent,
    buttons: `Every card has a "${buy}" button.${withPhotos.length ? ` Cards ${withPhotos.join(", ")} also have a "${more}" button.` : ""}${sent.length > withPhotos.length ? " The other cards have one photo only, so do not mention more photos for them." : ""}`,
    ...(skipped.length ? { not_sent: skipped, why: "Not available or could not be delivered. Do not repeat your greeting; describe the piece in one line instead." } : {}),
  };
}

async function sendPhotos(c: Ctx, i: Record<string, unknown>) {
  const p = byCode(c, i.code);
  if (!p) return { error: "That piece is not available." };
  const shown = (c.state.shown ?? []).includes(p.code);
  const idx = p.media.map((_, k) => k).filter((k) => !(shown && k === 0)).slice(0, 4);
  if (!idx.length) return { photos_sent: 0, note: "The card already showed the only photo. Offer to ask the team for more (call_owner video_or_more_photos)." };
  let n = 0;
  for (const k of idx) {
    const caption = n === 0 ? `${p.name} · Code ${p.code}` : "";
    const ok = await send(c, "image", caption, { code: p.code, image: mediaSrc(p.media[k], 480) }, () => c.transport.image(c.convo.phone, photoLink(p, k), caption || undefined));
    if (ok) n++;
  }
  return { photos_sent: n, photos_in_total: p.media.length };
}

async function priceCheck(c: Ctx, i: Record<string, unknown>) {
  const p = byCode(c, i.code);
  if (!p) return { error: "That piece is not available." };
  const lowest = lowestPrice(p.price, c.rules[p.code] ?? { floorPrice: null, maxDiscountPct: null, salesNotes: "" }, c.defaultPct);
  const ask = Number(i.customer_offer);
  const h = haggle(p.price, lowest, standing(c, p.code), Number.isFinite(ask) && ask > 0 ? ask : undefined);
  if (h.decision !== "fixed") {
    c.state = await chat.patchState(c.convo.id, (s) => ({ ...s, offers: { ...(s.offers ?? {}), [p.code]: { price: h.price, step: h.step, at: new Date().toISOString() } } }));
  }
  const guide = {
    fixed: "There is no room on this piece. Hold the listed price warmly and explain its value. Offer no discount.",
    offer: `You may offer ${inr(h.price)} as a special price for this customer. Offer exactly this, and nothing lower in this message. Do not call it final, your last price or the lowest: there may be a little more room later, but never hint at that either.`,
    accept: `Agree to ${inr(h.price)} and move straight to taking the order.`,
    final: `${inr(h.price)} is the final price for this piece. Hold it kindly. If it is beyond their budget, suggest pieces within their budget.`,
  }[h.decision];
  return { piece: p.name, listed_price: p.price, price_you_may_quote: h.price, decision: h.decision, guidance: guide };
}

async function placeOrder(c: Ctx, i: Record<string, unknown>) {
  if (i.confirmed !== true) return { error: "Send the customer the order summary and get a clear yes first, then call again with confirmed=true." };
  if (c.state.orderId) {
    const prev = await store.getOrder(c.state.orderId);
    if (prev && prev.status === "pending_payment") return { error: `Order ${prev.id} for ${inr(prev.total)} is already placed and waiting for payment. Do not create another; tell the customer the team will share payment details.` };
  }
  const name = String(i.name ?? "").trim().slice(0, 80);
  const line1 = String(i.address ?? "").trim().slice(0, 200), city = String(i.city ?? "").trim().slice(0, 80);
  const pincode = String(i.pincode ?? "").replace(/\D/g, "");
  if (name.length < 2) return { error: "Ask for the customer's full name." };
  if (line1.length < 5 || !city) return { error: "Ask for the full delivery address: house or flat, street or area, and city." };
  if (!/^[1-9]\d{5}$/.test(pincode)) return { error: "Ask for a valid 6-digit Indian pincode. We deliver within India only." };

  const lines = (Array.isArray(i.items) ? i.items : []).slice(0, 6) as { code?: unknown; qty?: unknown }[];
  const items: OrderItem[] = [];
  let listTotal = 0;
  for (const l of lines) {
    const fresh = await store.getProduct(String(l.code ?? "").replace(/\D/g, ""));
    const qty = Math.max(1, Math.min(10, Math.floor(Number(l.qty) || 1)));
    if (!fresh || fresh.status !== "live" || fresh.stock < 1) return { error: `Piece ${String(l.code)} has just sold out. Tell the customer kindly and suggest a similar piece.` };
    if (fresh.stock < qty) return { error: `Only ${fresh.stock} of ${fresh.name} left. Ask if that quantity is fine.` };
    // The price is decided here, never by the model: the listed price, or a special price price_check allowed.
    const unit = Math.min(fresh.price, standing(c, fresh.code)?.price ?? fresh.price);
    const floor = lowestPrice(fresh.price, c.rules[fresh.code] ?? { floorPrice: null, maxDiscountPct: null, salesNotes: "" }, c.defaultPct);
    if (unit < floor) return { error: "That price is not available any more. Call price_check again for the current price." };
    items.push({ code: fresh.code, name: fresh.name, qty, unitPrice: unit, lineTotal: unit * qty, image: fresh.media[0] ? mediaSrc(fresh.media[0], 480) : "" });
    listTotal += fresh.price * qty;
  }
  if (!items.length) return { error: "Say which piece the order is for." };
  const payable = items.reduce((s, x) => s + x.lineTotal, 0);
  const shipping = shippingFee(payable, pincode);
  const order: Order = {
    id: newOrderId(), createdAt: new Date().toISOString(), status: "pending_payment", customerName: name,
    phone: c.convo.phone.replace(/^sim:/, ""), email: "", address: { line1, society: "", tower: "", city, pincode },
    slot: delivery.slots.other[0], items, subtotal: listTotal, discount: listTotal - payable, offerCode: listTotal > payable ? "WHATSAPP" : "",
    shipping, total: payable + shipping, paymentMethod: "upi", paymentStatus: "pending", paymentRef: "", gatewayOrderId: "", stockTaken: false,
  };
  await store.createOrder(order);
  if (!c.convo.phone.startsWith("sim:")) await store.saveContact({ phone: order.phone, name, society: "" }).catch(() => {});
  await store.audit("assistant", "order.created", `${order.id} from WhatsApp ${c.convo.phone} ₹${order.total} awaiting payment`);
  c.state = await chat.patchState(c.convo.id, (s) => ({ ...s, orderId: order.id }));
  const before = (await chat.getConversation(c.convo.id))?.needsOwner ?? "";
  await chat.updateConversation(c.convo.id, { needsOwner: [`Send payment details for ${order.id} (${inr(order.total)})`, ...(before ? [before] : [])].join(" · ").slice(0, 400), name: c.convo.name || name });
  await note(c, `Order ${order.id} created: ${items.map((x) => `${x.name} ×${x.qty} at ${inr(x.unitPrice)}`).join(", ")}. Total ${inr(order.total)}${shipping ? ` incl. ${inr(shipping)} delivery` : ""}. Waiting for payment.`);
  return {
    order_id: order.id, items: items.map((x) => ({ name: x.name, qty: x.qty, price: x.unitPrice })), delivery_charge: shipping, total_to_pay: order.total,
    next: paymentMode === "off"
      ? "Tell the customer the order number and total, and that the team will send payment details (UPI or card) on this chat shortly. Do not invent payment details."
      : "Tell the customer the order number and total. The team will send the payment link on this chat shortly.",
  };
}

async function callOwner(c: Ctx, i: Record<string, unknown>) {
  const reason = String(i.reason ?? "other").replace(/_/g, " ");
  const text = String(i.note ?? "").trim().slice(0, 400);
  const stop = i.stop_assistant === true;
  // The owner is told once per matter, not on every message: a repeat of the same reason with much the same note is skipped.
  const words = (t: string) => new Set(t.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 3));
  const mine = words(text);
  const repeat = (c.state.flagNotes ?? []).some((f) => {
    if (f.reason !== reason) return false;
    const old = words(f.note);
    const shared = [...mine].filter((w) => old.has(w)).length;
    return shared / Math.max(1, Math.min(mine.size, old.size)) > 0.5;
  });
  if (!stop && (repeat || (c.state.flagNotes ?? []).length >= 6)) {
    return { ok: true, next: "The owner was already told about this earlier in the chat. Do not flag it again and do not keep repeating that the team will confirm; just carry on helping." };
  }
  const fresh = await chat.getConversation(c.convo.id);
  const need = [...new Set([...(fresh?.needsOwner ? fresh.needsOwner.split(" · ") : []), `${reason}${text ? `: ${text}` : ""}`.slice(0, 200)])].join(" · ").slice(0, 400);
  await chat.updateConversation(c.convo.id, { needsOwner: need, ...(stop ? { status: "human" as const } : {}) });
  c.state = await chat.patchState(c.convo.id, (s) => ({ ...s, flagNotes: [...(s.flagNotes ?? []), { reason, note: text }].slice(-8) }));
  await note(c, `Assistant asked for you (${reason})${stop ? " and stopped replying" : ""}. ${text}`);
  await store.audit("assistant", "chat.escalated", `${c.convo.phone} ${reason}`);
  if (stop) c.stopped = true;
  return stop
    ? { ok: true, next: "The owner has been told and will take over. Send one short, kind line saying the team will reply here soon. Then stop." }
    : { ok: true, next: "The owner has been told. Tell the customer once that you have asked the team, then keep helping. Do not flag this again." };
}

/** Words that only appear when the model is talking about its own work rather than to the customer. */
const INTERNAL = /\b(price_check|find_pieces|show_pieces|send_photos|place_order|call_owner|send_message|tool call|system prompt|my instructions|the rules say|catalogue entry|catalogue index|owner_notes|owner's notes|the customer (is|was|has|wants|asked|said)|stop_assistant)\b/i;

async function sendMessage(c: Ctx, i: Record<string, unknown>) {
  const text = tidyReply(String(i.text ?? ""));
  if (!text) return { error: "The message was empty." };
  if (INTERNAL.test(text)) return { error: "Not sent: this reads like internal notes, not a message to the customer. Rewrite it speaking directly to them, with no mention of tools, rules, notes or \"the customer\"." };
  // The same sentence twice in a row is a slip, not a reply.
  if (c.lastSaid === text) return { error: "Not sent: you already sent exactly this." };
  if (c.recent.some((r) => sameness(r, text) >= 0.75)) {
    return { error: "Not sent: you said nearly the same thing a moment ago. Say something new and shorter, or call no tool if there is nothing to add." };
  }
  c.recent.push(text);
  c.lastSaid = text;
  // A blank line starts a new bubble, the way people text: greeting, then the point, then the question.
  const parts = text.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean);
  const bubbles = parts.length > 3 ? [...parts.slice(0, 2), parts.slice(2).join("\n\n")] : parts;
  for (const b of bubbles) {
    if (!(await say(c, b))) return { sent: false, why: "WhatsApp could not deliver it. The owner has been told." };
  }
  return { sent: true };
}

async function runTool(c: Ctx, name: string, input: Record<string, unknown>): Promise<unknown> {
  switch (name) {
    case "send_message": return sendMessage(c, input);
    case "find_pieces": return findPieces(c, input);
    case "show_pieces": return showPieces(c, input);
    case "send_photos": return sendPhotos(c, input);
    case "price_check": return priceCheck(c, input);
    case "place_order": return placeOrder(c, input);
    case "call_owner": return callOwner(c, input);
    default: return { error: "Unknown tool." };
  }
}

// ---------- the chat so far, as the model reads it ----------
type Turn = Anthropic.MessageParam;
type Block = Anthropic.ContentBlockParam;

async function toTurns(c: Ctx, history: ChatMessage[]): Promise<Turn[]> {
  const turns: { role: "user" | "assistant"; content: Block[] }[] = [];
  const push = (role: "user" | "assistant", blocks: Block[]) => {
    const last = turns[turns.length - 1];
    if (last?.role === role) last.content.push(...blocks); else turns.push({ role, content: blocks });
  };
  // Only photos in the customer's latest, unanswered messages are looked at again.
  const lastOut = history.map((m) => m.direction).lastIndexOf("out");
  for (const [k, m] of history.entries()) {
    if (m.kind === "note") continue;
    if (m.direction === "in") {
      if (m.kind === "image") {
        const media = k > lastOut && typeof m.meta.mediaId === "string" ? await fetchMedia(m.meta.mediaId) : null;
        const sim = k > lastOut && typeof m.meta.dataUrl === "string" ? /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(m.meta.dataUrl) : null;
        if (media && /^image\/(jpeg|png|webp|gif)$/.test(media.mime)) {
          push("user", [{ type: "image", source: { type: "base64", media_type: media.mime as "image/jpeg", data: media.data.toString("base64") } }, { type: "text", text: m.body ? `[Customer sent this photo] ${m.body}` : "[Customer sent this photo]" }]);
        } else if (sim) {
          push("user", [{ type: "image", source: { type: "base64", media_type: sim[1] as "image/jpeg", data: sim[2] } }, { type: "text", text: m.body ? `[Customer sent this photo] ${m.body}` : "[Customer sent this photo]" }]);
        } else push("user", [{ type: "text", text: `[Customer sent a photo${m.body ? `: ${m.body}` : ""}]` }]);
      } else if (String(m.meta.buttonId ?? "").startsWith("campaign:")) {
        push("user", [{ type: "text", text: `[Customer tapped "${m.body}" on the offer message we sent: ${campaignTap(String(m.meta.buttonId))}]` }]);
      } else if (m.meta.buttonId) {
        const [act, code] = String(m.meta.buttonId).split(":");
        const p = byCode(c, code);
        const what = act === "buy" ? "wants to buy" : act === "photos" ? "wants more photos of" : "tapped a button on";
        push("user", [{ type: "text", text: `[Customer tapped "${m.body}": ${what} piece ${code}${p ? ` (${p.name})` : " (no longer available)"}]` }]);
      } else if (m.meta.unsupported) push("user", [{ type: "text", text: `[Customer sent a ${m.meta.unsupported}, which you cannot open. Ask them kindly to type their message.]` }]);
      else {
        // Swiped to reply to one of our messages: say which, so "this one" points at the right piece.
        const quoted = typeof m.meta.replyTo === "string" ? history.find((x) => x.waMessageId && x.waMessageId === m.meta.replyTo) : undefined;
        const q = quoted?.meta.code ? byCode(c, quoted.meta.code) : undefined;
        const ref = quoted
          ? quoted.meta.code
            ? `[Replying to the ${quoted.kind === "card" ? "card" : "photo"} of piece ${String(quoted.meta.code)}${q ? ` (${q.name})` : " (no longer available)"}] `
            : `[Replying to your message: "${quoted.body.slice(0, 120)}"] `
          : "";
        push("user", [{ type: "text", text: ref + (m.body || "[empty message]") }]);
      }
    } else if (m.sender === "owner") push("assistant", [{ type: "text", text: `[The store owner replied personally]: ${m.body}` }]);
    else if (m.kind === "card") push("assistant", [{ type: "text", text: `[You sent the card for piece ${String(m.meta.code)}: ${m.body.split("\n")[0].replace(/\*/g, "")}]` }]);
    else if (m.kind === "image") push("assistant", [{ type: "text", text: `[You sent a photo of piece ${String(m.meta.code)}]` }]);
    else push("assistant", [{ type: "text", text: m.body }]);
  }
  while (turns.length && turns[0].role !== "user") turns.shift();
  return turns;
}

function situation(c: Ctx) {
  const offers = Object.entries(c.state.offers ?? {}).filter(([, o]) => liveOffer(o)).map(([code, o]) => `${code} at ${inr(o.price)}`);
  const today = new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "long", day: "numeric", month: "long", year: "numeric" });
  return [
    "# This chat",
    `Customer's WhatsApp name: ${c.convo.name || "not known"}. Number starts +${c.convo.phone.replace(/^sim:/, "").slice(0, 2)}${c.convo.phone.startsWith("91") || c.convo.phone.startsWith("sim:") ? "" : " (outside India: we ship within India only)"}.`,
    `Today's date in India: ${today}.`,
    offers.length ? `Special prices already agreed in this chat: ${offers.join(", ")}.` : "No special prices agreed yet.",
    c.state.shown?.length ? `Cards already shown (newest last): ${c.state.shown.slice(-8).join(", ")}. Show something new unless they ask to see one again.` : "No cards shown yet.",
    c.state.orderId ? `An order was already created in this chat: ${c.state.orderId}.` : "",
    c.state.campaign && Date.now() - new Date(c.state.campaign.at).getTime() < 14 * 86_400_000
      ? `We sent this customer an offer message: "${c.state.campaign.text}"${c.state.campaign.codes.length ? ` It showed pieces ${c.state.campaign.codes.join(", ")}.` : ""} They are probably answering it, so "this", "the first one" or "price?" means those pieces. Do not greet them as a stranger, and aim to finish the order in this chat.` : "",
    c.state.optedOut ? "This customer wrote STOP. Answer only a real question about a piece or an order. If their message is not a question (ok, thanks, don't reply), call no tool at all: silence is the right answer." : "",
    "If the customer's last message is only a goodbye or thanks after you already said goodbye, you may stay silent by calling no tool.",
  ].filter(Boolean).join("\n");
}

const CLOSER = /^\s*(ok+(ay)?|k|kk|okie|thanks?|thank\s*you|thx|ty|bye|good\s*night|gn|done|fine|sure|hmm+|acch?a|theek\s*hai|ठीक\s*है|धन्यवाद|शुक्रिया|👍|🙏|👌|😊|❤️)[\s.!,🙏👍😊❤️]*$/iu;
const lastCustomerText = (history: ChatMessage[]) => [...history].reverse().find((m) => m.direction === "in")?.body ?? "";

/** Rough sameness of two messages: share of words in common. Catches the same reply sent twice in other words. */
function sameness(a: string, b: string) {
  const words = (t: string) => new Set(t.toLowerCase().replace(/[*_~]/g, "").split(/[^\p{L}\p{N}₹]+/u).filter((w) => w.length > 2));
  const x = words(a), y = words(b);
  if (x.size < 4 || y.size < 4) return 0;
  let common = 0;
  for (const w of x) if (y.has(w)) common++;
  return common / Math.min(x.size, y.size);
}

// ---------- one reply ----------
export type ReplyResult = { ok: boolean; reason?: string; usage?: { input: number; output: number; cached: number } };

async function think(c: Ctx): Promise<ReplyResult> {
  const history = await chat.listMessages(c.convo.id, HISTORY);
  const turns = await toTurns(c, history);
  if (!turns.length) return { ok: false, reason: "nothing to answer" };
  // The customer wrote or tapped while our last reply was still going out, so our bubbles were saved after it.
  // Restate their newest message at the end: the AI must always be answering the customer, never itself.
  if (turns[turns.length - 1].role === "assistant") {
    const late = [...history].reverse().find((m) => m.direction === "in" && m.kind !== "note");
    const again = late ? await toTurns(c, [late]) : [];
    const first = again[0]?.content;
    const blocks: Block[] = Array.isArray(first) ? first : [{ type: "text", text: typeof first === "string" ? first : "[The customer is waiting for your reply.]" }];
    turns.push({ role: "user", content: [{ type: "text", text: "[While your last messages were going out, the customer sent this. It is their newest message: answer it now, and do not repeat what you just said.]" }, ...blocks] });
  }
  const system: Anthropic.TextBlockParam[] = [
    { type: "text", text: systemPrompt(paymentMode) },
    { type: "text", text: catalogueIndex(c.products.slice(0, 800)), cache_control: { type: "ephemeral" } },
    { type: "text", text: situation(c) },
  ];
  const usage = { input: 0, output: 0, cached: 0 };
  let nudged = false;
  for (let step = 0; step < MAX_STEPS; step++) {
    const res = await client().messages.create({
      model: MODEL, max_tokens: 4000, system, tools: TOOLS, messages: turns,
      thinking: { type: "adaptive" }, output_config: { effort: EFFORT },
    });
    usage.input += res.usage.input_tokens; usage.output += res.usage.output_tokens; usage.cached += res.usage.cache_read_input_tokens ?? 0;
    if (res.stop_reason === "refusal") return { ok: false, reason: "The assistant declined to answer this message.", usage };
    const calls = res.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    // Plain text is never delivered: the customer only ever sees what goes through send_message, cards and photos.
    if (!calls.length) {
      if (c.delivered > 0) return { ok: true, usage };
      // Choosing silence is right after "ok", "thanks" or "bye", and for a customer who wrote STOP.
      if (c.state.optedOut || CLOSER.test(lastCustomerText(history))) return { ok: true, usage };
      if (nudged) return { ok: false, reason: "empty reply", usage };
      nudged = true;
      turns.push({ role: "assistant", content: res.content });
      turns.push({ role: "user", content: [{ type: "text", text: "[Store system] Nothing has reached the customer yet: text outside send_message is not delivered. Call send_message now with your reply to them." }] });
      continue;
    }
    turns.push({ role: "assistant", content: res.content });
    const results: Anthropic.ToolResultBlockParam[] = [];
    let refused = false;
    for (const call of calls) {
      let out: unknown;
      try {
        out = await runTool(c, call.name, (call.input ?? {}) as Record<string, unknown>);
      } catch (e) {
        console.error(`Tool ${call.name} failed:`, e);
        out = { error: "That did not work just now. Carry on without it, or tell the customer the team will follow up." };
      }
      if (call.name === "send_message" && (out as { error?: string }).error) refused = true;
      results.push({ type: "tool_result", tool_use_id: call.id, content: JSON.stringify(out) });
      if (c.halted) return { ok: true, usage };
      // WhatsApp refused a message: trying again in other words cannot help. Stop and tell the owner why.
      if (c.sendError) return { ok: false, reason: c.sendError, usage };
    }
    // When the turn was only messages and cards and ended on a message, the reply is complete: no need to ask the model again.
    const onlySpeech = calls.every((t) => t.name === "send_message" || t.name === "show_pieces");
    if (onlySpeech && calls[calls.length - 1].name === "send_message" && !refused && c.delivered > 0) return { ok: true, usage };
    if (c.stopped && c.delivered > 0 && calls[calls.length - 1].name === "send_message") return { ok: true, usage };
    turns.push({ role: "user", content: results });
  }
  return c.delivered > 0 ? { ok: true, usage } : { ok: false, reason: "The assistant took too many steps.", usage };
}

/** Last tidy-up before a message leaves: WhatsApp bold, no stray markdown, sensible length. */
function tidyReply(text: string) {
  return text
    .replace(/\*\*(.+?)\*\*/g, "*$1*")          // markdown bold to WhatsApp bold
    .replace(/^#{1,6}\s+/gm, "")                 // headings
    .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, "$1 $2") // markdown links
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, 3500);
}

/**
 * Answer the customer's latest messages in this chat. Safe to call for every incoming message:
 * a lock makes sure there is one reply at a time, and messages that arrive while it is writing are answered next.
 */
/** Add a reason to what the owner must do, keeping anything already waiting (a payment to collect matters most). */
const addFlag = (was: string, add: string) => (!was ? add : was.includes(add) ? was : `${was} · ${add}`);

export async function respond(conversationId: string, transport: Transport, opts: { waitMs?: number } = {}): Promise<ReplyResult> {
  if (!agentEnabled) return { ok: false, reason: "ANTHROPIC_API_KEY is not set." };
  // A short pause lets a burst of messages ("hi" / "red saree" / "under 8000") arrive, so they get one answer.
  if (opts.waitMs) await new Promise((r) => setTimeout(r, opts.waitMs));
  let got = false;
  for (let i = 0; i < 8 && !(got = await chat.takeReplyLock(conversationId)); i++) await new Promise((r) => setTimeout(r, 2500));
  if (!got) return { ok: false, reason: "busy" };
  let result: ReplyResult = { ok: false, reason: "nothing to answer" };
  let answered = "";
  try {
    for (let round = 0; round < 3; round++) {
      // Everything the reply needs is fetched at the same time, not one after another.
      const catalogue = Promise.all([store.listProducts(), store.listSalesRules(), store.getDefaultDiscount()]);
      catalogue.catch(() => {});
      const [convo, settings, history] = await Promise.all([chat.getConversation(conversationId), chat.getBotSettings(), chat.listMessages(conversationId, 12)]);
      if (!convo) return { ok: false, reason: "chat not found" };
      if (!chat.botMayReply(settings, convo.phone, convo.status)) return { ok: false, reason: "assistant is off for this chat" };
      const real = history.filter((m) => m.kind !== "note");
      const last = real[real.length - 1];
      const newestIn = [...real].reverse().find((m) => m.direction === "in");
      // First round: answer if the customer spoke last. Later rounds: answer anything that arrived while we were replying,
      // even though our own bubbles were saved after it.
      const done = round > 0 ? newestIn?.id === answered
        : convo.state?.answeredIn ? newestIn?.id === convo.state.answeredIn
        : last?.direction !== "in"; // chats from before answeredIn was kept
      if (!newestIn || done) break;
      answered = newestIn.id;
      await transport.seen(newestIn.waMessageId);
      const [all, rules, defaultPct] = await catalogue;
      const ctx: Ctx = { convo, transport, products: sellable(all, rules), rules, defaultPct, state: convo.state ?? {}, stopped: false, delivered: 0,
        recent: real.filter((m) => m.sender === "ai" && m.kind === "text").slice(-6).map((m) => m.body) };
      result = await think(ctx);
      if (result.ok) await chat.patchState(conversationId, (st) => ({ ...st, answeredIn: newestIn.id }));
      if (!result.ok) {
        const failedSend = Boolean(ctx.sendError);
        await note(ctx, failedSend
          ? `The assistant's reply was not delivered: ${ctx.sendError}. Fix that, then press Hand back or reply yourself.`
          : `The assistant could not reply (${result.reason ?? "unknown"}). Please answer this customer yourself.`);
        await chat.updateConversation(conversationId, { needsOwner: addFlag(ctx.convo.needsOwner, failedSend ? `Reply not delivered: ${ctx.sendError}` : "Assistant could not reply") });
        break;
      }
      if (ctx.stopped || ctx.halted) break;
    }
  } catch (e) {
    console.error("Assistant failed:", e);
    const msg = e instanceof Anthropic.APIError ? `AI service error ${e.status}` : "unexpected error";
    await chat.addMessage({ conversationId, direction: "out", sender: "system", kind: "note", body: `The assistant could not reply (${msg}). Please answer this customer yourself.` }).catch(() => {});
    const was = (await chat.getConversation(conversationId).catch(() => null))?.needsOwner ?? "";
    await chat.updateConversation(conversationId, { needsOwner: addFlag(was, "Assistant could not reply") }).catch(() => {});
    result = { ok: false, reason: msg };
  } finally {
    await chat.releaseReplyLock(conversationId).catch(() => {});
  }
  return result;
}

/** English version of a message, for the owner's inbox. */
export async function translate(text: string): Promise<string | null> {
  if (!agentEnabled || !text.trim()) return null;
  try {
    const res = await client().messages.create({
      model: MODEL, max_tokens: 1000, output_config: { effort: "low" },
      system: "Translate the WhatsApp message into plain English for a shop owner. Keep product names, codes and prices as they are. Reply with the translation only. If it is already English, reply with it unchanged.",
      messages: [{ role: "user", content: text.slice(0, 3000) }],
    });
    return res.content.filter((b): b is Anthropic.TextBlock => b.type === "text").map((b) => b.text).join("").trim() || null;
  } catch (e) {
    console.error("Translate failed:", e);
    return null;
  }
}
