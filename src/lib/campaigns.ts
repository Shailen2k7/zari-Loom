// WhatsApp campaigns: the contact list, messages approved by Meta, and the queue that sends them slowly and safely.
// Consent, STOP, the daily limit and "at most 2 a week" are checked again for every person at the moment of sending.
import "server-only";
import { campaignButtons } from "./campaign-buttons";
import crypto from "node:crypto";
import sharp from "sharp";
import { site } from "@/config/site";
import * as chat from "./chat-store";
import { cardMedia, inr, mediaSrc } from "./format";
import { notifyOwner } from "./push";
import { absolute } from "./seo";
import { audit, check, getProduct, list, readDb, sb, unsubscribeContact, usingSupabase, writeDb } from "./store";
import type { Campaign, CampaignStats, Product, Recipient, TemplateKind, WaTemplate } from "./types";
import { createTemplate, numberHealth, sendTemplate, templateStatuses, uploadMedia, uploadSample, WaError } from "./wa";

const DAY = 86_400_000;
const INDIAN = /^91[6-9]\d{9}$/;
const now = () => new Date().toISOString();

// ---------- contacts ----------
export type ImportResult = { total: number; added: number; updated: number; stopped: number };

/** `consent` is the owner's own statement of how these people agreed. Without it they are saved but never messaged. */
export async function importContacts(people: { phone: string; name: string }[], group: string, consent: string): Promise<ImportResult> {
  if (usingSupabase) {
    return check(await sb().rpc("import_contacts", { p_rows: people, p_group: group, p_consent: consent, p_source: "import" })) as ImportResult;
  }
  const db = readDb(), have = new Map(db.contacts.map((c) => [c.phone, c]));
  const r: ImportResult = { total: people.length, added: 0, updated: 0, stopped: 0 };
  for (const p of people) {
    let c = have.get(p.phone);
    if (c) r.updated++;
    else {
      r.added++;
      c = { phone: p.phone, name: "", society: "", optInAt: null, optInSource: "", consentText: "", unsubscribedAt: null };
      db.contacts.unshift(c); have.set(p.phone, c);
    }
    if (c.unsubscribedAt) r.stopped++;
    c.name ||= p.name;
    c.groups = [...new Set([...(c.groups ?? []), group])];
    if (consent && !c.optInAt && !c.unsubscribedAt) { c.optInAt = now(); c.optInSource = "import"; c.consentText = consent; }
  }
  writeDb(db);
  return r;
}

/** Group "" is everybody. `sendable` counts only people who agreed and did not write STOP. */
export async function contactGroups(): Promise<{ group: string; total: number; sendable: number }[]> {
  if (usingSupabase) {
    return list(await sb().rpc("contact_groups")).map((r) => ({ group: r.grp, total: Number(r.total), sendable: Number(r.sendable) }));
  }
  const all = readDb().contacts, names = ["", ...new Set(all.flatMap((c) => c.groups ?? []))];
  return names.map((g) => {
    const in_ = all.filter((c) => !g || c.groups?.includes(g));
    return { group: g, total: in_.length, sendable: in_.filter((c) => c.optInAt && !c.unsubscribedAt && INDIAN.test(c.phone)).length };
  });
}

// ---------- messages (templates) ----------
/* eslint-disable @typescript-eslint/no-explicit-any */
const toTemplate = (r: any): WaTemplate => ({
  name: r.name, title: r.title, kind: r.kind, body: r.body, pieces: r.pieces ?? [], status: r.status, reason: r.reason, createdAt: r.created_at,
});
const toCampaign = (r: any): Campaign => ({
  id: r.id, name: r.name, template: r.template, group: r.segment, scheduledAt: r.scheduled_at ?? r.created_at, status: r.status,
  dailyLimit: r.daily_limit, note: r.note ?? "", createdAt: r.created_at,
});
/* eslint-enable @typescript-eslint/no-explicit-any */

export async function listTemplates(): Promise<WaTemplate[]> {
  if (usingSupabase) return list(await sb().from("wa_templates").select("*").order("created_at", { ascending: false }).limit(100)).map(toTemplate);
  return [...(readDb().templates ?? [])].reverse();
}
async function getTemplate(name: string) {
  if (usingSupabase) {
    const r = check(await sb().from("wa_templates").select("*").eq("name", name).maybeSingle());
    return r ? toTemplate(r) : null;
  }
  return readDb().templates?.find((t) => t.name === name) ?? null;
}

/** Ask Meta which messages are approved now, and remember the answer. */
export async function refreshTemplates(): Promise<WaTemplate[]> {
  const mine = await listTemplates();
  if (!mine.length) return mine;
  const meta = await templateStatuses();
  for (const t of mine) {
    const m = meta.get(t.name);
    if (!m || (m.status === t.status && m.reason === t.reason)) continue;
    Object.assign(t, m);
    if (usingSupabase) check(await sb().from("wa_templates").update(m).eq("name", t.name));
    else { const db = readDb(); Object.assign(db.templates!.find((x) => x.name === t.name)!, m); writeDb(db); }
  }
  return mine;
}

/** WhatsApp wants JPEG, and crops tall photos. Place the whole photo on a plain square so nothing is cut off. */
async function pieceJpeg(p: Product): Promise<Buffer> {
  const m = cardMedia(p);
  if (!m) throw new WaError(`Piece ${p.code} has no photo.`);
  const res = await fetch(absolute(mediaSrc(m, 1200)), { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`Photo of ${p.code} could not be read (${res.status})`);
  return sharp(Buffer.from(await res.arrayBuffer())).resize({ width: 1080, height: 1080, fit: "contain", background: "#f3f4f0" }).jpeg({ quality: 84 }).toBuffer();
}

const STOP_LINE = "Reply STOP to stop these messages.";
const quick = (kind: TemplateKind) => ({ type: "BUTTONS", buttons: campaignButtons(kind).map(([text]) => ({ type: "QUICK_REPLY", text })) });
const cardText = (p: { name: string; price: number }) => `${p.name.slice(0, 120)}\n${inr(p.price)}`;

/** Write the message into Meta's format and send it for approval. */
export async function submitTemplate(input: { title: string; kind: TemplateKind; body: string; products: Product[] }): Promise<WaTemplate> {
  const { title, kind, body, products } = input;
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40) || "message";
  const name = `${slug}_${Date.now().toString(36)}`;
  const handles = await Promise.all(products.map(async (p) => uploadSample(await pieceJpeg(p))));
  const header = (i: number) => ({ type: "HEADER", format: "IMAGE", example: { header_handle: [handles[i]] } });
  const components =
    kind === "catalogue" ? [
      { type: "BODY", text: `${body}\n\n${STOP_LINE}` }, // swipeable messages have no footer
      { type: "CAROUSEL", cards: products.map((p, i) => ({ components: [header(i), { type: "BODY", text: cardText(p) }, quick(kind)] })) },
    ] : [
      ...(kind === "photo" ? [header(0)] : []),
      { type: "BODY", text: body },
      { type: "FOOTER", text: STOP_LINE },
      quick(kind),
    ];
  const { status } = await createTemplate(name, components);
  const t: WaTemplate = {
    name, title, kind, body, status, reason: "", createdAt: now(),
    pieces: products.map((p) => ({ code: p.code, name: p.name, price: p.price })),
  };
  if (usingSupabase) check(await sb().from("wa_templates").insert({ name, title, kind, body, pieces: t.pieces, status }));
  else { const db = readDb(); db.templates = [...(db.templates ?? []), t]; writeDb(db); }
  return t;
}

/** The parts WhatsApp needs on every send: the pictures, and what each button means to the assistant. */
function sendParts(t: WaTemplate, media: string[]): unknown[] {
  const buttons = (code?: string) => campaignButtons(t.kind, code).map(([, payload], i) => ({ type: "button", sub_type: "quick_reply", index: String(i), parameters: [{ type: "payload", payload }] }));
  const image = (i: number) => ({ type: "header", parameters: [{ type: "image", image: { id: media[i] } }] });
  if (t.kind === "catalogue") {
    return [{ type: "carousel", cards: t.pieces.map((p, i) => ({ card_index: i, components: [image(i), ...buttons(p.code)] })) }];
  }
  if (t.kind === "photo") return [image(0), ...buttons(t.pieces[0].code)];
  return buttons();
}

/** A price or stock change makes the approved message untrue. Returns why it must not go out, or the pieces. */
async function currentPieces(t: WaTemplate): Promise<Product[] | string> {
  const out: Product[] = [];
  for (const was of t.pieces) {
    const p = await getProduct(was.code);
    if (!p || p.status !== "live" || p.stock < 1) return `Piece ${was.code} (${was.name}) is no longer in the shop.`;
    if (t.kind === "catalogue" && p.price !== was.price) return `The price of ${was.code} (${was.name}) changed from ${inr(was.price)} to ${inr(p.price)}. Make a new message with the right price.`;
    out.push(p);
  }
  return out;
}

const mediaCache = new Map<string, { ids: string[]; at: number }>();
async function mediaFor(t: WaTemplate, products: Product[]) {
  const hit = mediaCache.get(t.name);
  if (hit && Date.now() - hit.at < DAY) return hit.ids;
  const ids = await Promise.all(products.map(async (p) => uploadMedia(await pieceJpeg(p))));
  mediaCache.set(t.name, { ids, at: Date.now() });
  return ids;
}

/** One copy to the owner's own test number, so they see exactly what customers will get. */
export async function sendTest(templateName: string, phone: string) {
  const t = await getTemplate(templateName);
  if (!t) throw new WaError("This message no longer exists.");
  const pieces = await currentPieces(t);
  if (typeof pieces === "string") throw new WaError(pieces);
  const waId = await sendTemplate(phone, t.name, sendParts(t, await mediaFor(t, pieces)));
  // Keep the test in the owner's own chat: its delivery (or Meta's reason for not delivering it) shows up there,
  // and tapping its buttons behaves exactly as it will for a customer.
  const convo = await chat.openConversation(phone, "");
  await chat.addMessage({
    conversationId: convo.id, direction: "out", sender: "owner", kind: "note", waMessageId: waId, status: "sent",
    body: `Test of "${t.title}" sent to this number. If it does not arrive, the reason from WhatsApp will show here.`, meta: { test: t.name },
  });
  await chat.patchState(convo.id, (s) => ({ ...s, campaign: { text: t.body.slice(0, 600), codes: t.pieces.map((p) => p.code), at: new Date().toISOString() } }));
}

// ---------- campaigns ----------
export async function listCampaigns(): Promise<(Campaign & { stats: CampaignStats })[]> {
  const none: CampaignStats = { total: 0, queued: 0, sent: 0, delivered: 0, read: 0, replied: 0, failed: 0, skipped: 0, stopped: 0 };
  if (usingSupabase) {
    const [rows, stats] = await Promise.all([
      sb().from("broadcasts").select("*").order("created_at", { ascending: false }).limit(50), sb().rpc("broadcast_stats"),
    ]);
    const by = new Map(list(stats).map((s) => [s.broadcast_id, Object.fromEntries(Object.keys(none).map((k) => [k, Number(s[k])])) as unknown as CampaignStats]));
    return list(rows).map((r) => ({ ...toCampaign(r), stats: by.get(r.id) ?? none }));
  }
  const db = readDb();
  return [...(db.campaigns ?? [])].reverse().map((c) => {
    const r = (db.recipients ?? []).filter((x) => x.campaignId === c.id);
    const n = (...s: string[]) => r.filter((x) => s.includes(x.status)).length;
    return { ...c, stats: {
      total: r.length, queued: n("queued", "sending"), sent: n("sent", "delivered", "read"), delivered: n("delivered", "read"), read: n("read"),
      replied: r.filter((x) => x.repliedAt).length, failed: n("failed"), skipped: n("skipped"), stopped: r.filter((x) => x.optedOutAt).length,
    } };
  });
}

export async function createCampaign(c: { name: string; template: string; group: string; scheduledAt: string; dailyLimit: number; by: string }): Promise<{ people: number }> {
  const t = await getTemplate(c.template);
  if (!t || t.status !== "APPROVED") throw new WaError("Meta has not approved this message yet.");
  const pieces = await currentPieces(t);
  if (typeof pieces === "string") throw new WaError(pieces);
  if (usingSupabase) {
    // Paused until everyone is in the queue, so a sending run can never start on half a list.
    const row = check(await sb().from("broadcasts").insert({
      name: c.name, template: c.template, segment: c.group, scheduled_at: c.scheduledAt, daily_limit: c.dailyLimit, status: "paused", created_by: c.by,
    }).select("id").single()) as { id: string };
    const people = check(await sb().rpc("queue_broadcast", { p_id: row.id, p_group: c.group })) as number;
    await setCampaign(row.id, people ? "running" : "cancelled", people ? "" : "Nobody in this group has agreed to messages.");
    return { people };
  }
  const db = readDb(), id = crypto.randomUUID();
  const to = db.contacts.filter((x) => x.optInAt && !x.unsubscribedAt && INDIAN.test(x.phone) && (!c.group || x.groups?.includes(c.group)));
  db.campaigns = [...(db.campaigns ?? []), {
    id, name: c.name, template: c.template, group: c.group, scheduledAt: c.scheduledAt, dailyLimit: c.dailyLimit, createdAt: now(),
    status: to.length ? "running" : "cancelled", note: to.length ? "" : "Nobody in this group has agreed to messages.",
  }];
  db.recipients = [...(db.recipients ?? []), ...to.map((x): Recipient => ({
    id: crypto.randomUUID(), campaignId: id, phone: x.phone, status: "queued", waMessageId: "", error: "", sentAt: null, repliedAt: null, optedOutAt: null,
  }))];
  writeDb(db);
  return { people: to.length };
}

export async function setCampaign(id: string, status: Campaign["status"], note = "") {
  if (usingSupabase) {
    // A finished or cancelled campaign never starts again.
    check(await sb().from("broadcasts").update({ status, note, ...(status === "done" ? { finished_at: now() } : {}) }).eq("id", id).in("status", ["running", "paused"]));
    return;
  }
  const db = readDb(), c = db.campaigns?.find((x) => x.id === id);
  if (c && ["running", "paused"].includes(c.status)) { c.status = status; c.note = note; writeDb(db); }
}

async function pause(c: Campaign, why: string) {
  await setCampaign(c.id, "paused", why);
  await audit("campaigns", "campaign.paused", `${c.name}: ${why}`);
  await notifyOwner({ kind: "needs", tag: `campaign-${c.id}`, url: "/admin/campaigns", title: `Campaign paused · ${c.name}`, body: why.slice(0, 160) }).catch(() => {});
}

async function claim(c: Campaign, n: number): Promise<{ id: string; phone: string }[]> {
  if (usingSupabase) return list(await sb().rpc("claim_recipients", { p_id: c.id, p_limit: n }));
  const db = readDb(), all = db.recipients ?? [], since = (ms: number) => new Date(Date.now() - ms).toISOString();
  const people = new Map(db.contacts.map((x) => [x.phone, x]));
  const week = new Map<string, number>();
  for (const r of all) if (r.sentAt && r.sentAt > since(7 * DAY) && !["failed", "skipped"].includes(r.status)) week.set(r.phone, (week.get(r.phone) ?? 0) + 1);
  for (const r of all) {
    if (r.campaignId !== c.id) continue;
    if (r.status === "sending" && r.sentAt! < since(600_000)) { r.status = "failed"; r.error = "Sending was interrupted, so it was not tried again"; }
    if (r.status !== "queued") continue;
    const p = people.get(r.phone);
    if (!p?.optInAt || p.unsubscribedAt) { r.status = "skipped"; r.error = "Unsubscribed or no consent"; }
    else if ((week.get(r.phone) ?? 0) >= 2) { r.status = "skipped"; r.error = "Already had 2 campaigns this week"; }
  }
  const room = c.dailyLimit - all.filter((r) => r.sentAt && r.sentAt > since(DAY) && r.status !== "skipped").length;
  const take = all.filter((r) => r.campaignId === c.id && r.status === "queued").slice(0, Math.max(0, Math.min(n, room)));
  for (const r of take) { r.status = "sending"; r.sentAt = now(); }
  writeDb(db);
  return take.map((r) => ({ id: r.id, phone: r.phone }));
}

async function mark(id: string, patch: { status: Recipient["status"]; waMessageId?: string; error?: string }) {
  if (usingSupabase) {
    check(await sb().from("broadcast_recipients").update({
      status: patch.status, ...(patch.waMessageId ? { wa_message_id: patch.waMessageId } : {}), error: patch.error ?? "",
      ...(patch.status === "queued" ? { sent_at: null } : {}),
    }).eq("id", id));
    return;
  }
  const db = readDb(), r = db.recipients?.find((x) => x.id === id);
  if (r) { Object.assign(r, patch, patch.status === "queued" ? { sentAt: null } : {}); writeDb(db); }
}

/** Trouble with one number, not with the campaign: carry on with the next person. */
const ONE_PERSON = new Set([131026, 131049, 131050, 131021, 131047, 131030]);
/** Meta says we are too fast: leave the rest for the next run. */
const TOO_FAST = new Set([130429, 131056, 80007, 4]);

const PER_RUN = 30, AT_ONCE = 5;

/** Customers are only messaged between 10 am and 8 pm in India. */
export function sendingHours(d = new Date()) {
  const h = Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: "Asia/Kolkata" }).format(d));
  return h >= 10 && h < 20;
}

/** One short run, started every two minutes by Netlify. Sends the next few messages of the oldest campaign that is due. */
export async function runCampaigns(at = new Date()): Promise<{ sent: number; why?: string }> {
  if (!sendingHours(at)) return { sent: 0, why: "outside 10 am to 8 pm" };
  const due = (await listCampaigns()).filter((c) => c.status === "running" && c.scheduledAt <= at.toISOString()).reverse();
  let sent = 0;
  for (const c of due) {
    if (c.stats.queued === 0) {
      await setCampaign(c.id, "done");
      await audit("campaigns", "campaign.done", `${c.name}: ${c.stats.sent} sent`);
      continue;
    }
    // Too many people saying stop is the first sign of trouble: pause before Meta lowers our rating.
    if (c.note !== "resumed" && c.stats.stopped >= 5 && c.stats.stopped > c.stats.sent * 0.03) {
      await pause(c, `${c.stats.stopped} of ${c.stats.sent} people asked to stop. Check the message and the list before you resume.`);
      continue;
    }
    const health = await numberHealth();
    if (health.quality === "RED") { await pause(c, "Meta rates your number's quality as low. Wait a few days before sending more."); continue; }
    const t = await getTemplate(c.template);
    const pieces = t ? await currentPieces(t) : "The message for this campaign is missing.";
    if (!t || typeof pieces === "string") { await pause(c, String(pieces)); continue; }
    let parts: unknown[];
    try {
      parts = sendParts(t, await mediaFor(t, pieces));
    } catch (e) {
      await pause(c, `The photos could not be prepared: ${(e as Error).message}`);
      continue;
    }
    const people = await claim({ ...c, dailyLimit: health.limit ? Math.min(c.dailyLimit, health.limit) : c.dailyLimit }, PER_RUN);
    let stop = "", slow = false;
    const work = [...people];
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
      for (let p = work.shift(); p; p = work.shift()) {
        if (stop || slow) { await mark(p.id, { status: "queued" }); continue; }
        try {
          const id = await sendTemplate(p.phone, t.name, parts);
          await mark(p.id, { status: "sent", waMessageId: id });
          sent++;
        } catch (e) {
          const code = e instanceof WaError ? e.code : 0, msg = (e as Error).message;
          if (TOO_FAST.has(code)) { slow = true; await mark(p.id, { status: "queued" }); }
          else if (!(e instanceof WaError)) await mark(p.id, { status: "failed", error: "No answer from WhatsApp, so it was not tried again" });
          else if (ONE_PERSON.has(code)) await mark(p.id, { status: "failed", error: msg.slice(0, 200) });
          else { stop = msg; await mark(p.id, { status: "queued" }); }
        }
      }
    }));
    if (stop) { await pause(c, `WhatsApp said: ${stop}`); continue; }
    if (people.length) break; // one campaign per run keeps it well inside the time limit
  }
  return { sent };
}

// ---------- what customers do next (called by the webhook) ----------
/** A delivery tick. Returns true when it belonged to a campaign message. */
export async function campaignStatus(waMessageId: string, status: string, error = "", code = 0): Promise<boolean> {
  const rank: Record<string, number> = { sending: 0, sent: 1, delivered: 2, read: 3, failed: 4 };
  let r: { id: string; status: string; phone: string } | null;
  if (usingSupabase) r = check(await sb().from("broadcast_recipients").select("id, status, phone").eq("wa_message_id", waMessageId).maybeSingle());
  else r = readDb().recipients?.find((x) => x.waMessageId === waMessageId) ?? null;
  if (!r) return false;
  if ((rank[status] ?? 0) > (rank[r.status] ?? 0)) await mark(r.id, { status: status as Recipient["status"], error });
  // They pressed "Stop promotions" inside WhatsApp itself: same as writing STOP to us.
  if (code === 131050) await unsubscribeContact(r.phone);
  return true;
}

/**
 * A customer wrote. If we sent them a campaign in the last week, count the reply (once), put the campaign message
 * into their chat so the owner sees what they are answering, and tell the assistant which pieces it showed.
 */
export async function campaignReply(phone: string, conversationId: string, stopped: boolean) {
  const since = new Date(Date.now() - 7 * DAY).toISOString();
  let r: { id: string; campaign: string; waId: string; sentAt: string; replied: boolean } | null = null;
  if (usingSupabase) {
    const x = list(await sb().from("broadcast_recipients").select("id, broadcast_id, wa_message_id, sent_at, replied_at").eq("phone", phone)
      .in("status", ["sent", "delivered", "read"]).gt("sent_at", since).order("sent_at", { ascending: false }).limit(1))[0];
    if (x) r = { id: x.id, campaign: x.broadcast_id, waId: x.wa_message_id ?? "", sentAt: x.sent_at, replied: Boolean(x.replied_at) };
  } else {
    const x = (readDb().recipients ?? []).filter((y) => y.phone === phone && ["sent", "delivered", "read"].includes(y.status) && y.sentAt! > since)
      .sort((a, b) => b.sentAt!.localeCompare(a.sentAt!))[0];
    if (x) r = { id: x.id, campaign: x.campaignId, waId: x.waMessageId, sentAt: x.sentAt!, replied: Boolean(x.repliedAt) };
  }
  if (!r || (r.replied && !stopped)) return;
  if (usingSupabase) {
    check(await sb().from("broadcast_recipients").update({ ...(r.replied ? {} : { replied_at: now() }), ...(stopped ? { opted_out_at: now() } : {}) }).eq("id", r.id));
  } else {
    const db = readDb(), x = db.recipients!.find((y) => y.id === r.id)!;
    x.repliedAt ??= now();
    if (stopped) x.optedOutAt = now();
    writeDb(db);
  }
  if (r.replied) return;
  const c = (await listCampaigns()).find((x) => x.id === r.campaign);
  const t = c ? await getTemplate(c.template) : null;
  if (!t) return;
  const pieces = t.pieces.map((p) => `${p.name} (${p.code})`).join("\n");
  await chat.addMessage({
    conversationId, direction: "out", sender: "system", kind: "text", waMessageId: r.waId || undefined, status: "read",
    body: [t.body, pieces].filter(Boolean).join("\n\n"), meta: { campaign: c!.name, ...(t.pieces.length === 1 ? { code: t.pieces[0].code } : {}) },
  });
  await chat.patchState(conversationId, (s) => ({ ...s, campaign: { text: t.body.slice(0, 600), codes: t.pieces.map((p) => p.code), at: r.sentAt } }));
}

/** Only our own scheduled job may start a run. */
export function tickKey() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error("SESSION_SECRET is missing or too short.");
  return crypto.createHmac("sha256", s).update("campaign-tick").digest("hex");
}

export const consentStatement = (how: string) => `The owner of ${site.brand} confirmed that these customers agreed to get offers on WhatsApp. How they agreed: ${how}`;
