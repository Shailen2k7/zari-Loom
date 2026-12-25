"use server";
// What the owner can do in the inbox: reply, take over, hand back, set who the assistant answers, try it out.
import { after } from "next/server";
import { respond, translate } from "@/lib/agent";
import * as chat from "@/lib/chat-store";
import { digits } from "@/lib/format";
import { requireAdmin } from "@/lib/session";
import { audit } from "@/lib/store";
import type { BotMode } from "@/lib/types";
import { fileInfo, fileLink, mediaReady, safePath, uploadTicket } from "@/lib/chat-media";
import { sendDocument, sendVideo, silent, waConfigured, WaError, whatsapp } from "@/lib/wa";

type Done = { ok: true } | { error: string };
const fail = (e: unknown, fallback: string): { error: string } => {
  console.error(fallback, e);
  return { error: e instanceof WaError ? `WhatsApp said: ${e.message}` : fallback };
};
const DAY = 24 * 60 * 60 * 1000;
const SIM = "sim:owner";

/** Reply to a customer yourself. Sending a message takes the chat over from the assistant. */
export async function ownerReply(conversationId: string, text: string): Promise<Done> {
  const who = await requireAdmin();
  const body = String(text || "").trim().slice(0, 4000);
  if (!body) return { error: "Write a message first." };
  try {
    const c = await chat.getConversation(String(conversationId));
    if (!c) return { error: "This chat no longer exists." };
    if (c.phone.startsWith("sim:")) return { error: "This is the test chat. Type as the customer instead." };
    if (!waConfigured) return { error: "WhatsApp is not connected yet, so the message cannot be sent." };
    if (!c.lastInboundAt || Date.now() - new Date(c.lastInboundAt).getTime() > DAY) {
      return { error: "WhatsApp only allows a free reply within 24 hours of the customer's last message. After that, an approved template is needed." };
    }
    const id = await whatsapp.text(c.phone, body);
    await chat.addMessage({ conversationId: c.id, direction: "out", sender: "owner", kind: "text", body, waMessageId: id || undefined, status: "sent" });
    // Replying deals with most flags, but a payment still to collect stays until you press Done.
    const keep = c.needsOwner.split(" · ").filter((f) => /^Send payment details/i.test(f)).join(" · ");
    await chat.updateConversation(c.id, { status: "human", unread: 0, needsOwner: keep });
    await audit(who, "chat.owner_reply", c.phone);
    return { ok: true };
  } catch (e) {
    return fail(e, "Could not send the message. Please try again.");
  }
}

const MB = 1024 * 1024;
/** Why a photo, video or file cannot go to this chat right now, or "" when it can. */
async function cannotSend(conversationId: string) {
  const c = await chat.getConversation(String(conversationId));
  if (!c) return { c, why: "This chat no longer exists." };
  if (c.phone.startsWith("sim:")) return { c, why: "This is the test chat. Use + to send a photo as the customer." };
  if (!waConfigured) return { c, why: "WhatsApp is not connected yet, so files cannot be sent." };
  if (!mediaReady) return { c, why: "Sending files needs the live database. It works on the website, not on this computer." };
  if (!c.lastInboundAt || Date.now() - new Date(c.lastInboundAt).getTime() > DAY) return { c, why: "WhatsApp only allows a free reply within 24 hours of the customer's last message." };
  return { c, why: "" };
}

/** Step 1 of sending a file: a one-time address the browser uploads it to, straight into storage. */
export async function mediaTicket(conversationId: string, mime: string, name: string, size: number): Promise<{ ok: true; url: string; path: string } | { error: string }> {
  await requireAdmin();
  try {
    const { why } = await cannotSend(conversationId);
    if (why) return { error: why };
    if (size > 50 * MB) return { error: "That file is over 50 MB. WhatsApp cannot send it; try a shorter video or a smaller file." };
    if (!mime && !name) return { error: "This file cannot be read. Try another one." };
    return { ok: true, ...(await uploadTicket(String(conversationId), String(mime || "application/octet-stream"), String(name || "file"))) };
  } catch (e) {
    return fail(e, "Could not get the file ready. Please try again.");
  }
}

/** Step 2: send the uploaded file. Photos and playable videos arrive as such; anything else as a download. */
export async function ownerMedia(conversationId: string, path: string, name: string, caption: string): Promise<Done> {
  const who = await requireAdmin();
  try {
    const { c, why } = await cannotSend(conversationId);
    if (why || !c) return { error: why || "This chat no longer exists." };
    if (!safePath(path) || !path.startsWith(`out/${c.id.replace(/[^\w-]/g, "")}/`)) return { error: "That upload does not belong to this chat." };
    const info = await fileInfo(path);
    if (!info) return { error: "The upload did not finish. Please try again." };
    const mime = info.mime.split(";")[0].trim().toLowerCase();
    const text = String(caption || "").trim().slice(0, 1000);
    const file = String(name || "file").slice(0, 200);
    // Meta fetches the file from this link within seconds; a day is plenty if it retries.
    const link = await fileLink(path, 24 * 3600);
    const kind = /^image\/(jpeg|png)$/.test(mime) && info.size <= 5 * MB ? "image"
      : /^video\/(mp4|3gpp)$/.test(mime) && info.size <= 16 * MB ? "video" : "file";
    const id = kind === "image" ? await whatsapp.image(c.phone, link, text || undefined)
      : kind === "video" ? await sendVideo(c.phone, link, text || undefined)
      : await sendDocument(c.phone, link, file, text || undefined);
    await chat.addMessage({
      conversationId: c.id, direction: "out", sender: "owner", kind: kind === "image" ? "image" : "text",
      body: text || (kind === "image" ? "" : kind === "video" ? "🎥 Video" : `📄 ${file}`),
      waMessageId: id || undefined, status: "sent",
      meta: { path, mime, size: info.size, ...(kind === "image" ? {} : { media: { kind, mime, name: file } }) },
    });
    const keep = c.needsOwner.split(" · ").filter((f) => /^Send payment details/i.test(f)).join(" · ");
    await chat.updateConversation(c.id, { status: "human", unread: 0, needsOwner: keep });
    await audit(who, "chat.owner_media", `${c.phone} ${kind}`);
    return { ok: true };
  } catch (e) {
    return fail(e, "Could not send the file. Please try again.");
  }
}

/** Stop the assistant on this chat: the owner answers from here. */
export async function takeOver(conversationId: string): Promise<Done> {
  const who = await requireAdmin();
  try {
    await chat.updateConversation(String(conversationId), { status: "human" });
    await chat.addMessage({ conversationId: String(conversationId), direction: "out", sender: "system", kind: "note", body: "You took over this chat. The assistant will not reply until you hand it back." });
    await audit(who, "chat.take_over", String(conversationId));
    return { ok: true };
  } catch (e) {
    return fail(e, "Could not take over just now.");
  }
}

/** Give the chat back to the assistant. If the customer is waiting for an answer, it replies straight away. */
export async function handBack(conversationId: string): Promise<Done> {
  const who = await requireAdmin();
  try {
    const c = await chat.getConversation(String(conversationId));
    if (!c) return { error: "This chat no longer exists." };
    await chat.updateConversation(c.id, { status: "ai", needsOwner: "" });
    await chat.addMessage({ conversationId: c.id, direction: "out", sender: "system", kind: "note", body: "You handed this chat back to the assistant." });
    await audit(who, "chat.hand_back", c.phone);
    after(() => respond(c.id, c.phone.startsWith("sim:") ? silent : whatsapp).catch((e) => console.error("Reply after hand back failed:", e)));
    return { ok: true };
  } catch (e) {
    return fail(e, "Could not hand back just now.");
  }
}

/** Opening a chat clears its unread count. */
export async function markRead(conversationId: string): Promise<Done> {
  await requireAdmin();
  try {
    await chat.updateConversation(String(conversationId), { unread: 0 });
    return { ok: true };
  } catch (e) {
    return fail(e, "Could not update the chat.");
  }
}

/** The owner has dealt with what the assistant asked for. */
export async function clearNeed(conversationId: string): Promise<Done> {
  await requireAdmin();
  try {
    await chat.updateConversation(String(conversationId), { needsOwner: "" });
    return { ok: true };
  } catch (e) {
    return fail(e, "Could not update the chat.");
  }
}

/** Who the assistant answers: nobody, only the test numbers, or everyone. */
export async function saveBot(mode: BotMode, numbers: string[]): Promise<Done> {
  const who = await requireAdmin();
  if (!["off", "test", "on"].includes(mode)) return { error: "Unknown setting." };
  const clean = [...new Set((Array.isArray(numbers) ? numbers : []).map((n) => {
    const d = digits(String(n));
    return d.length === 10 ? "91" + d : d; // a bare 10-digit number is an Indian mobile
  }).filter((d) => d.length >= 8 && d.length <= 15))].slice(0, 25);
  try {
    await chat.setBotSettings({ mode, testNumbers: clean });
    await audit(who, "assistant.mode", `${mode}${mode === "test" ? ` (${clean.length} test numbers)` : ""}`);
    return { ok: true };
  } catch (e) {
    return fail(e, "Could not save the setting.");
  }
}

/** English version of one message, kept with the message so it is only translated once. */
export async function translateMessage(conversationId: string, messageId: string): Promise<{ ok: true; text: string } | { error: string }> {
  await requireAdmin();
  try {
    const m = (await chat.listMessages(String(conversationId), 300)).find((x) => x.id === messageId);
    if (!m) return { error: "Message not found." };
    if (typeof m.meta.en === "string") return { ok: true, text: m.meta.en };
    const text = await translate(m.body);
    if (!text) return { error: "Could not translate just now." };
    await chat.patchMessageMeta(m.id, { en: text });
    return { ok: true, text };
  } catch (e) {
    return fail(e, "Could not translate just now.");
  }
}

// ---------- test chat: talk to the assistant as a customer, without WhatsApp ----------
/** Send a message as a pretend customer. Nothing leaves the dashboard. Returns the test chat's id. */
export async function simSend(input: { text?: string; buttonId?: string; buttonTitle?: string; dataUrl?: string }): Promise<{ ok: true; id: string } | { error: string }> {
  await requireAdmin();
  try {
    const c = await chat.openConversation(SIM, "Test customer");
    const dataUrl = typeof input.dataUrl === "string" && /^data:image\/(jpeg|png|webp);base64,/.test(input.dataUrl) && input.dataUrl.length < 4_000_000 ? input.dataUrl : "";
    const text = String(input.text || "").trim().slice(0, 2000);
    if (!text && !input.buttonId && !dataUrl) return { error: "Write a message first." };
    if (c.status !== "ai") await chat.updateConversation(c.id, { status: "ai", needsOwner: "" });
    await chat.addMessage({
      conversationId: c.id, direction: "in", sender: "customer", kind: dataUrl ? "image" : "text",
      body: input.buttonId ? String(input.buttonTitle || "Button").slice(0, 40) : text,
      meta: { ...(input.buttonId ? { buttonId: String(input.buttonId).slice(0, 60) } : {}), ...(dataUrl ? { dataUrl } : {}) },
    });
    after(() => respond(c.id, silent, { waitMs: 400 }).catch((e) => console.error("Test chat reply failed:", e)));
    return { ok: true, id: c.id };
  } catch (e) {
    return fail(e, "Could not send to the test chat. If this is new, run the WhatsApp SQL file in Supabase first.");
  }
}

/** Start the test chat again from nothing (forgets offers and pieces shown). */
export async function simReset(): Promise<{ ok: true; id: string } | { error: string }> {
  await requireAdmin();
  try {
    const c = await chat.openConversation(SIM, "Test customer");
    await chat.clearConversation(c.id);
    return { ok: true, id: c.id };
  } catch (e) {
    return fail(e, "Could not reset the test chat.");
  }
}
