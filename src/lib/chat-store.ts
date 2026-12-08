// WhatsApp conversations: storage for the assistant and the owner's inbox.
// Same two drivers as store.ts (Supabase, or the local JSON file). Server only.
import "server-only";
import crypto from "node:crypto";
import { notifyOwner } from "./push";
import { check, getRule, list, readDb, sb, setRule, usingSupabase, writeDb } from "./store";
import type { BotMode, ChatKind, ChatMessage, ChatSender, ChatState, ChatStatus, Conversation } from "./types";

/* eslint-disable @typescript-eslint/no-explicit-any */
const toConversation = (r: any): Conversation => ({
  id: r.id, phone: r.phone ?? "", name: r.name ?? "", status: r.status, needsOwner: r.needs_owner ?? "",
  unread: r.unread ?? 0, language: r.language ?? "", lastPreview: r.last_preview ?? "",
  lastMessageAt: r.last_message_at ?? r.created_at, lastInboundAt: r.last_inbound_at ?? null,
  state: r.state ?? {}, createdAt: r.created_at,
});
const toMessage = (r: any): ChatMessage => ({
  id: r.id, conversationId: r.conversation_id, direction: r.direction, sender: r.sender ?? (r.direction === "in" ? "customer" : "ai"),
  kind: r.kind, body: r.body, meta: r.meta ?? {}, waMessageId: r.wa_message_id ?? "", status: r.status ?? "", createdAt: r.created_at,
});
/* eslint-enable @typescript-eslint/no-explicit-any */

const preview = (kind: ChatKind, body: string) =>
  (kind === "image" ? "📷 " + (body || "Photo") : body).replace(/\s+/g, " ").trim().slice(0, 120);

// ---------- conversations ----------
export async function getConversation(id: string): Promise<Conversation | null> {
  if (usingSupabase) {
    const r = check(await sb().from("conversations").select("*").eq("id", id).maybeSingle());
    return r ? toConversation(r) : null;
  }
  return readDb().chats?.find((c) => c.id === id) ?? null;
}

export async function getConversationByPhone(phone: string): Promise<Conversation | null> {
  if (usingSupabase) {
    const r = check(await sb().from("conversations").select("*").eq("phone", phone).maybeSingle());
    return r ? toConversation(r) : null;
  }
  return readDb().chats?.find((c) => c.phone === phone) ?? null;
}

/** Find the chat for this number, or start one. A new chat always starts with the assistant. */
export async function openConversation(phone: string, name: string): Promise<Conversation> {
  const existing = await getConversationByPhone(phone);
  if (existing) {
    if (name && name !== existing.name) await updateConversation(existing.id, { name });
    return name ? { ...existing, name } : existing;
  }
  const now = new Date().toISOString();
  if (usingSupabase) {
    const res = await sb().from("conversations").insert({ phone, name, status: "ai", last_message_at: now }).select("*").single();
    if (res.error?.code === "23505") return (await getConversationByPhone(phone))!; // two first messages at once
    return toConversation(check(res));
  }
  const db = readDb();
  const c: Conversation = {
    id: crypto.randomUUID(), phone, name, status: "ai", needsOwner: "", unread: 0, language: "", lastPreview: "",
    lastMessageAt: now, lastInboundAt: null, state: {}, createdAt: now,
  };
  db.chats = [c, ...(db.chats ?? [])];
  writeDb(db);
  return c;
}

export async function listConversations(limit = 200): Promise<Conversation[]> {
  if (usingSupabase) {
    return list(await sb().from("conversations").select("*").not("phone", "is", null)
      .order("last_message_at", { ascending: false }).limit(limit)).map(toConversation);
  }
  return [...(readDb().chats ?? [])].sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt)).slice(0, limit);
}

export type ConversationPatch = Partial<Pick<Conversation, "name" | "status" | "needsOwner" | "unread" | "language" | "state">>;

export async function updateConversation(id: string, patch: ConversationPatch) {
  await write(id, patch);
  // Whenever a chat starts needing the owner (a question for them, a new order, a reply that failed), their phone buzzes.
  if (patch.needsOwner) {
    const c = await getConversation(id).catch(() => null);
    if (c && !c.phone.startsWith("sim:")) {
      const order = /^Send payment details/i.test(patch.needsOwner);
      await notifyOwner({
        kind: order ? "order" : "needs", tag: id, url: `/assistant?c=${id}`,
        title: order ? `New order · ${c.name || "+" + c.phone}` : `Needs you · ${c.name || "+" + c.phone}`,
        body: patch.needsOwner.split(" · ")[order ? 0 : patch.needsOwner.split(" · ").length - 1].slice(0, 160),
      });
    }
  }
}
async function write(id: string, patch: ConversationPatch) {
  if (usingSupabase) {
    const m: Record<string, unknown> = {};
    if (patch.name !== undefined) m.name = patch.name;
    if (patch.status !== undefined) m.status = patch.status;
    if (patch.needsOwner !== undefined) m.needs_owner = patch.needsOwner;
    if (patch.unread !== undefined) m.unread = patch.unread;
    if (patch.language !== undefined) m.language = patch.language;
    if (patch.state !== undefined) m.state = patch.state;
    if (Object.keys(m).length) check(await sb().from("conversations").update(m).eq("id", id));
    return;
  }
  const db = readDb();
  const c = db.chats?.find((x) => x.id === id);
  if (!c) return;
  Object.assign(c, patch);
  writeDb(db);
}

/** Merge into the assistant's memory for this chat (offers made, pieces shown, order created). */
export async function patchState(id: string, fn: (s: ChatState) => ChatState): Promise<ChatState> {
  const c = await getConversation(id);
  const next = fn(c?.state ?? {});
  await updateConversation(id, { state: next });
  return next;
}

// ---------- messages ----------
export type NewMessage = {
  conversationId: string; direction: "in" | "out"; sender: ChatSender; kind: ChatKind; body: string;
  meta?: Record<string, unknown>; waMessageId?: string; status?: string;
};

/**
 * Save one message and update the chat's preview, time and unread count.
 * Returns null when this WhatsApp message was already saved (Meta sometimes delivers a message twice).
 */
export async function addMessage(m: NewMessage): Promise<ChatMessage | null> {
  const now = new Date().toISOString();
  const fromCustomer = m.direction === "in";
  const visible = m.kind !== "note";
  if (usingSupabase) {
    const res = await sb().from("messages").insert({
      conversation_id: m.conversationId, direction: m.direction, sender: m.sender, kind: m.kind, body: m.body,
      meta: m.meta ?? {}, wa_message_id: m.waMessageId || null, status: m.status ?? "",
    }).select("*").single();
    if (res.error?.code === "23505") return null;
    const row = toMessage(check(res));
    if (visible) {
      const c = await getConversation(m.conversationId);
      check(await sb().from("conversations").update({
        last_message_at: now, last_preview: preview(m.kind, m.body),
        ...(fromCustomer ? { last_inbound_at: now, unread: (c?.unread ?? 0) + 1 } : {}),
      }).eq("id", m.conversationId));
    }
    return row;
  }
  const db = readDb();
  db.chatMessages ??= [];
  if (m.waMessageId && db.chatMessages.some((x) => x.waMessageId === m.waMessageId)) return null;
  const row: ChatMessage = {
    id: crypto.randomUUID(), conversationId: m.conversationId, direction: m.direction, sender: m.sender, kind: m.kind,
    body: m.body, meta: m.meta ?? {}, waMessageId: m.waMessageId ?? "", status: m.status ?? "", createdAt: now,
  };
  db.chatMessages.push(row);
  const c = db.chats?.find((x) => x.id === m.conversationId);
  if (c && visible) {
    c.lastMessageAt = now;
    c.lastPreview = preview(m.kind, m.body);
    if (fromCustomer) { c.lastInboundAt = now; c.unread += 1; }
  }
  writeDb(db);
  return row;
}

/** Messages of one chat, oldest first. `limit` keeps the most recent ones. */
export async function listMessages(conversationId: string, limit = 200): Promise<ChatMessage[]> {
  if (usingSupabase) {
    const rows = list(await sb().from("messages").select("*").eq("conversation_id", conversationId)
      .order("created_at", { ascending: false }).limit(limit));
    return rows.reverse().map(toMessage);
  }
  return (readDb().chatMessages ?? []).filter((m) => m.conversationId === conversationId).slice(-limit);
}

/** The latest tick WhatsApp reported for a message we sent ("sent", "delivered", "read", "failed"). */
export async function messageStatus(waMessageId: string): Promise<string> {
  if (usingSupabase) {
    const r = check(await sb().from("messages").select("status").eq("wa_message_id", waMessageId).maybeSingle()) as { status: string } | null;
    return r?.status ?? "";
  }
  return readDb().chatMessages?.find((x) => x.waMessageId === waMessageId)?.status ?? "";
}

/** WhatsApp accepted a message and later could not deliver it. Saves why, and returns the chat it belongs to. */
export async function markFailed(waMessageId: string, error: string): Promise<string | null> {
  if (usingSupabase) {
    const r = check(await sb().from("messages").select("id, meta, conversation_id").eq("wa_message_id", waMessageId).maybeSingle()) as { id: string; meta: Record<string, unknown>; conversation_id: string } | null;
    if (!r) return null;
    check(await sb().from("messages").update({ status: "failed", meta: { ...(r.meta ?? {}), error } }).eq("id", r.id));
    return r.conversation_id;
  }
  const db = readDb();
  const m = db.chatMessages?.find((x) => x.waMessageId === waMessageId);
  if (!m) return null;
  m.status = "failed"; m.meta = { ...m.meta, error };
  writeDb(db);
  return m.conversationId;
}

/** Delivery ticks from WhatsApp. Never moves a status backwards (read stays read). */
export async function setMessageStatus(waMessageId: string, status: string) {
  const rank: Record<string, number> = { "": 0, sent: 1, delivered: 2, read: 3, failed: 4 };
  if (usingSupabase) {
    const r = check(await sb().from("messages").select("id, status").eq("wa_message_id", waMessageId).maybeSingle()) as { id: string; status: string } | null;
    if (r && (rank[status] ?? 0) > (rank[r.status] ?? 0)) check(await sb().from("messages").update({ status }).eq("id", r.id));
    return;
  }
  const db = readDb();
  const m = db.chatMessages?.find((x) => x.waMessageId === waMessageId);
  if (m && (rank[status] ?? 0) > (rank[m.status] ?? 0)) { m.status = status; writeDb(db); }
}

export async function patchMessageMeta(id: string, extra: Record<string, unknown>) {
  if (usingSupabase) {
    const r = check(await sb().from("messages").select("meta").eq("id", id).maybeSingle()) as { meta: Record<string, unknown> } | null;
    if (r) check(await sb().from("messages").update({ meta: { ...(r.meta ?? {}), ...extra } }).eq("id", id));
    return;
  }
  const db = readDb();
  const m = db.chatMessages?.find((x) => x.id === id);
  if (m) { m.meta = { ...m.meta, ...extra }; writeDb(db); }
}

// ---------- reply lock: one reply at a time per chat ----------
const localLocks = new Map<string, number>();

export async function takeReplyLock(id: string, seconds = 90): Promise<boolean> {
  if (usingSupabase) return Boolean(check(await sb().rpc("take_reply_lock", { p_id: id, p_seconds: seconds })));
  const until = localLocks.get(id) ?? 0;
  if (until > Date.now()) return false;
  localLocks.set(id, Date.now() + seconds * 1000);
  return true;
}
export async function releaseReplyLock(id: string) {
  if (usingSupabase) {
    await sb().from("conversations").update({ reply_lock_until: null }).eq("id", id);
    return;
  }
  localLocks.delete(id);
}

// ---------- assistant settings ----------
export type BotSettings = { mode: BotMode; testNumbers: string[] };

export async function getBotSettings(): Promise<BotSettings> {
  const [mode, nums] = await Promise.all([getRule<string>("bot_mode", "test"), getRule<unknown>("bot_test_numbers", [])]);
  return {
    mode: mode === "on" || mode === "off" ? mode : "test",
    testNumbers: Array.isArray(nums) ? nums.map(String) : [],
  };
}
export async function setBotSettings(s: BotSettings) {
  await setRule("bot_mode", s.mode);
  await setRule("bot_test_numbers", s.testNumbers);
}

/** Should the assistant answer this number right now? */
export function botMayReply(s: BotSettings, phone: string, status: ChatStatus) {
  if (status !== "ai") return false;
  if (phone.startsWith("sim:")) return true; // the dashboard test chat always works
  if (s.mode === "on") return true;
  return s.mode === "test" && s.testNumbers.includes(phone);
}

/** For the dashboard badge: chats waiting on the owner. */
export async function inboxWaiting(): Promise<number> {
  const all = await listConversations(300);
  return all.filter((c) => !c.phone.startsWith("sim:") && (c.needsOwner || (c.status === "human" && c.unread > 0))).length;
}

/** Wipe one chat's messages and memory (used by the dashboard test chat only). */
export async function clearConversation(id: string) {
  if (usingSupabase) {
    check(await sb().from("messages").delete().eq("conversation_id", id));
    check(await sb().from("conversations").update({ state: {}, status: "ai", needs_owner: "", unread: 0, last_preview: "", last_inbound_at: null }).eq("id", id));
    return;
  }
  const db = readDb();
  db.chatMessages = (db.chatMessages ?? []).filter((m) => m.conversationId !== id);
  const c = db.chats?.find((x) => x.id === id);
  if (c) Object.assign(c, { state: {}, status: "ai", needsOwner: "", unread: 0, lastPreview: "", lastInboundAt: null });
  writeDb(db);
}
