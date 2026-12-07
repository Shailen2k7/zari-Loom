// WhatsApp webhook: Meta calls this for every message a customer sends and every delivery tick.
// It checks the signature, saves the message, answers Meta at once, and lets the assistant reply in the background.
import { after } from "next/server";
import { respond } from "@/lib/agent";
import * as chat from "@/lib/chat-store";
import { notifyOwner } from "@/lib/push";
import { audit, unsubscribeContact } from "@/lib/store";
import { parseWebhook, verifyHandshake, verifySignature, whatsapp, type Inbound } from "@/lib/wa";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** One-time check when the webhook address is saved in the Meta dashboard. */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  if (verifyHandshake(q.get("hub.mode"), q.get("hub.verify_token"))) {
    return new Response(q.get("hub.challenge") ?? "", { status: 200, headers: { "Content-Type": "text/plain" } });
  }
  return new Response("Forbidden", { status: 403 });
}

const STOP = /^\s*(stop|unsubscribe|opt\s*out|बंद\s*करो|बंद)\s*[.!]*\s*$/i;

async function save(m: Inbound): Promise<{ id: string; reply: boolean } | null> {
  const convo = await chat.openConversation(m.phone, m.name);
  const row = await chat.addMessage({
    conversationId: convo.id, direction: "in", sender: "customer", waMessageId: m.waMessageId,
    kind: m.type === "image" ? "image" : "text",
    body: m.type === "voice" ? "🎤 Voice note" : m.type === "other" ? `[${m.what}]` : m.text,
    meta: {
      ...(m.buttonId ? { buttonId: m.buttonId } : {}),
      ...(m.mediaId ? { mediaId: m.mediaId } : {}),
      ...(m.type === "voice" ? { unsupported: "voice note" } : m.type === "other" ? { unsupported: m.what } : {}),
    },
  });
  if (!row) return null; // Meta delivered this message a second time
  if (m.type === "text" && STOP.test(m.text)) {
    await unsubscribeContact(m.phone);
    const text = "Done. You will not get offers or updates from us on WhatsApp. If you ever need us, just send a message here.";
    const id = await whatsapp.text(m.phone, text).catch(() => "");
    await chat.addMessage({ conversationId: convo.id, direction: "out", sender: "system", kind: "text", body: text, waMessageId: id || undefined, status: id ? "sent" : "failed" });
    return { id: convo.id, reply: false };
  }
  const settings = await chat.getBotSettings();
  const reply = chat.botMayReply(settings, convo.phone, convo.status);
  // The owner's phone buzzes at once when nobody else will answer; when the assistant is answering, only if they asked for every message.
  await notifyOwner({
    kind: reply ? "chat" : "direct", tag: convo.id, url: `/assistant?c=${convo.id}`,
    title: convo.name || m.name || `+${m.phone}`,
    body: (row.kind === "image" ? `📷 ${row.body || "Photo"}` : row.body).slice(0, 160),
  });
  return { id: convo.id, reply };
}

export async function POST(req: Request) {
  const raw = await req.text();
  if (!verifySignature(raw, req.headers.get("x-hub-signature-256"))) return new Response("Invalid signature", { status: 401 });
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return new Response("Bad request", { status: 400 });
  }
  const { messages, statuses } = parseWebhook(body);
  const toAnswer = new Set<string>();
  try {
    for (const s of statuses) await chat.setMessageStatus(s.waMessageId, s.status);
    for (const m of messages) {
      const r = await save(m);
      if (r?.reply) toAnswer.add(r.id);
    }
  } catch (e) {
    // Tell Meta to try again later: the message is not saved yet.
    console.error("WhatsApp webhook could not save:", e);
    return new Response("Temporarily unavailable", { status: 503 });
  }
  // Answer Meta straight away; the assistant writes its reply after the response has gone.
  for (const id of toAnswer) {
    after(async () => {
      try {
        await respond(id, whatsapp, { waitMs: 1200 });
      } catch (e) {
        console.error("Assistant reply failed:", e);
        await audit("assistant", "chat.error", id).catch(() => {});
      }
    });
  }
  return Response.json({ ok: true });
}
