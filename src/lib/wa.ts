// WhatsApp Cloud API (Meta) over plain HTTPS. Server only: uses the permanent token.
// Text, photos, product cards with buttons, read receipts with a typing indicator, and webhook checks.
import "server-only";
import crypto from "node:crypto";

const TOKEN = process.env.WHATSAPP_TOKEN || "";
const PHONE_ID = process.env.WHATSAPP_PHONE_NUMBER_ID || "";
const APP_SECRET = process.env.WHATSAPP_APP_SECRET || "";
const VERIFY_TOKEN = process.env.WHATSAPP_VERIFY_TOKEN || "";
const GRAPH = "https://graph.facebook.com/v23.0";

/** True when the number can send: token and phone number id are set. */
export const waConfigured = Boolean(TOKEN && PHONE_ID);
/** What is still missing, in the owner's words (for the inbox setup card). */
export function waMissing(): string[] {
  return [
    !TOKEN && "WHATSAPP_TOKEN",
    !PHONE_ID && "WHATSAPP_PHONE_NUMBER_ID",
    !APP_SECRET && "WHATSAPP_APP_SECRET",
    !VERIFY_TOKEN && "WHATSAPP_VERIFY_TOKEN",
  ].filter(Boolean) as string[];
}

// ---------- webhook checks ----------
/** Meta signs every webhook body with the app secret. Reject anything that does not match. */
export function verifySignature(rawBody: string, header: string | null): boolean {
  if (!APP_SECRET || !header?.startsWith("sha256=")) return false;
  const expected = crypto.createHmac("sha256", APP_SECRET).update(rawBody).digest("hex");
  const a = Buffer.from(header.slice(7)), b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
/** The one-time handshake when the webhook address is saved in the Meta dashboard. */
export function verifyHandshake(mode: string | null, token: string | null): boolean {
  if (!VERIFY_TOKEN || mode !== "subscribe" || !token) return false;
  const a = Buffer.from(token), b = Buffer.from(VERIFY_TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---------- sending ----------
export class WaError extends Error {
  constructor(message: string, public code = 0) { super(message); }
}

async function post(body: Record<string, unknown>): Promise<string> {
  if (!waConfigured) throw new WaError("WhatsApp is not connected yet.");
  const res = await fetch(`${GRAPH}/${PHONE_ID}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", ...body }),
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await res.json().catch(() => ({}))) as { messages?: { id: string }[]; error?: { message?: string; code?: number } };
  if (!res.ok) throw new WaError(json.error?.message || `WhatsApp refused the message (${res.status}).`, json.error?.code ?? res.status);
  return json.messages?.[0]?.id ?? "";
}

const to = (phone: string) => ({ recipient_type: "individual", to: phone });
/** WhatsApp limits: body 1024 (interactive) or 4096 (text), button title 20, footer 60. */
const cut = (s: string, n: number) => (s.length <= n ? s : s.slice(0, n - 1).trimEnd() + "…");

export type CardButton = { id: string; title: string };
export type Card = { image: string; body: string; footer?: string; buttons: CardButton[] };

/** How messages leave the building. The real one talks to Meta; the test one only records. */
export interface Transport {
  text(phone: string, body: string): Promise<string>;
  image(phone: string, link: string, caption?: string): Promise<string>;
  card(phone: string, card: Card): Promise<string>;
  /** Blue ticks on the customer's message, plus "typing…" while the reply is written. */
  seen(waMessageId: string): Promise<void>;
}

export const whatsapp: Transport = {
  text: (phone, body) => post({ ...to(phone), type: "text", text: { body: cut(body, 4096), preview_url: /https?:\/\//.test(body) } }),
  image: (phone, link, caption) => post({ ...to(phone), type: "image", image: { link, ...(caption ? { caption: cut(caption, 1024) } : {}) } }),
  card: (phone, c) => post({
    ...to(phone), type: "interactive",
    interactive: {
      type: "button",
      header: { type: "image", image: { link: c.image } },
      body: { text: cut(c.body, 1024) },
      ...(c.footer ? { footer: { text: cut(c.footer, 60) } } : {}),
      action: { buttons: c.buttons.slice(0, 3).map((b) => ({ type: "reply", reply: { id: cut(b.id, 256), title: cut(b.title, 20) } })) },
    },
  }),
  async seen(waMessageId) {
    if (!waMessageId) return;
    // Best effort: a missed tick must never stop a reply.
    await post({ status: "read", message_id: waMessageId, typing_indicator: { type: "text" } }).catch(() => {});
  },
};

/** Used by the dashboard test chat and the automated tests: nothing is sent anywhere. */
export const silent: Transport = {
  text: async () => "", image: async () => "", card: async () => "", seen: async () => {},
};

// ---------- customer photos ----------
/** Download a photo the customer sent (Meta keeps it for a limited time). Returns null if it is gone. */
export async function fetchMedia(mediaId: string): Promise<{ data: Buffer; mime: string } | null> {
  if (!TOKEN || !/^[\w-]+$/.test(mediaId)) return null;
  try {
    const meta = await fetch(`${GRAPH}/${mediaId}`, { headers: { Authorization: `Bearer ${TOKEN}` }, signal: AbortSignal.timeout(10_000) });
    if (!meta.ok) return null;
    const { url, mime_type } = (await meta.json()) as { url?: string; mime_type?: string };
    // Only ever follow Meta's own media hosts with our token.
    if (!url || !/^https:\/\/[\w.-]+\.(fbcdn\.net|facebook\.com|whatsapp\.net)\//.test(url)) return null;
    const file = await fetch(url, { headers: { Authorization: `Bearer ${TOKEN}` }, signal: AbortSignal.timeout(15_000) });
    if (!file.ok) return null;
    const data = Buffer.from(await file.arrayBuffer());
    if (data.length > 8 * 1024 * 1024) return null;
    return { data, mime: mime_type || file.headers.get("content-type") || "image/jpeg" };
  } catch {
    return null;
  }
}

// ---------- reading webhooks ----------
export type Inbound = {
  waMessageId: string;
  phone: string;
  name: string;
  /** text: typed message · button: tapped a card button · image: sent a photo · voice: voice note · other: anything else */
  type: "text" | "button" | "image" | "voice" | "other";
  text: string;
  buttonId?: string;
  mediaId?: string;
  /** For "other": what it was (sticker, location, document…). */
  what?: string;
  /** WhatsApp id of the message the customer swiped to reply to (a card, usually). */
  replyTo?: string;
};
export type StatusUpdate = { waMessageId: string; status: string; error?: string };

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Pull the messages and delivery ticks out of a webhook body. Ignores anything not for our number. */
export function parseWebhook(body: any): { messages: Inbound[]; statuses: StatusUpdate[] } {
  const messages: Inbound[] = [], statuses: StatusUpdate[] = [];
  if (body?.object !== "whatsapp_business_account") return { messages, statuses };
  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const v = change?.value;
      if (change?.field !== "messages" || !v) continue;
      if (PHONE_ID && v.metadata?.phone_number_id && v.metadata.phone_number_id !== PHONE_ID) continue;
      const names = new Map<string, string>((v.contacts ?? []).map((c: any) => [String(c.wa_id), String(c.profile?.name ?? "")]));
      for (const m of v.messages ?? []) {
        const phone = String(m.from ?? "").replace(/\D/g, "");
        if (!phone || !m.id) continue;
        const base = { waMessageId: String(m.id), phone, name: (names.get(phone) ?? "").slice(0, 80), ...(m.context?.id ? { replyTo: String(m.context.id) } : {}) };
        if (m.type === "text") messages.push({ ...base, type: "text", text: String(m.text?.body ?? "").slice(0, 4000) });
        else if (m.type === "interactive") {
          const r = m.interactive?.button_reply ?? m.interactive?.list_reply;
          messages.push({ ...base, type: "button", text: String(r?.title ?? ""), buttonId: String(r?.id ?? "") });
        } else if (m.type === "button") messages.push({ ...base, type: "button", text: String(m.button?.text ?? ""), buttonId: String(m.button?.payload ?? "") });
        else if (m.type === "image") messages.push({ ...base, type: "image", text: String(m.image?.caption ?? "").slice(0, 1000), mediaId: String(m.image?.id ?? "") });
        else if (m.type === "audio") messages.push({ ...base, type: "voice", text: "" });
        else if (m.type === "reaction" || m.type === "system") continue; // a thumbs-up is not a question
        else if (m.type === "sticker") messages.push({ ...base, type: "other", text: "", what: "sticker" });
        else if (m.type === "location") {
          const l = m.location ?? {};
          const where = [l.name, l.address].filter(Boolean).join(", ");
          messages.push({ ...base, type: "text", text: `[Shared a location${where ? `: ${where}` : ""} (${l.latitude}, ${l.longitude})]`.slice(0, 600) });
        } else if (m.type === "contacts") {
          const who = (m.contacts ?? []).map((k: any) => `${k.name?.formatted_name ?? ""} ${(k.phones ?? []).map((ph: any) => ph.phone).join(", ")}`.trim()).join("; ");
          messages.push({ ...base, type: "text", text: `[Shared a contact: ${who || "no details"}]`.slice(0, 600) });
        } else if (m.type === "document" && /^image\//.test(String(m.document?.mime_type ?? ""))) {
          messages.push({ ...base, type: "image", text: String(m.document?.caption ?? "").slice(0, 1000), mediaId: String(m.document?.id ?? "") });
        }
        else messages.push({ ...base, type: "other", text: "", what: String(m.type ?? "message") });
      }
      for (const s of v.statuses ?? []) {
        if (s?.id && s?.status) {
          const e = s.errors?.[0];
          statuses.push({ waMessageId: String(s.id), status: String(s.status), ...(e ? { error: String(e.error_data?.details || e.message || e.title || `code ${e.code}`).slice(0, 200) } : {}) });
        }
      }
    }
  }
  return { messages, statuses };
}
/* eslint-enable @typescript-eslint/no-explicit-any */
