// WhatsApp webhook: Meta calls this for every message a customer sends and every delivery tick.
// It checks the signature, saves the message, answers Meta at once, and lets the assistant reply in the background.
import { after } from "next/server";
import { respond } from "@/lib/agent";
import * as chat from "@/lib/chat-store";
import { keepInbound } from "@/lib/chat-media";
import { campaignReply, campaignStatus } from "@/lib/campaigns";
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

// A video or file the customer sent: its caption, or a short label. The player shows the file itself.
function mediaLabel(m: Inbound): string {
  if (m.text) return m.text;
  return m.what === "video" ? "🎥 Video" : `📄 ${m.fileName || "File"}`;
}

// What the owner sees in the chat for a message nobody can open here.
function otherLabel(m: Inbound): string {
  const what = m.what ?? "message";
  const icon = what === "video" ? "🎥" : what === "file" ? "📄" : what === "sticker" ? "🙂" : "⚠️";
  const kind = what.charAt(0).toUpperCase() + what.slice(1);
  if (what === "sticker") return `${icon} Sticker`;
  if (what === "video" || what === "file") return `${icon} ${kind}${m.text ? `: ${m.text}` : ""}. The assistant cannot open these, so it asked them to type what they need.`;
  return `${icon} Customer sent a ${what}. WhatsApp does not pass these to business apps, so the assistant asked them to type it.`;
}

async function save(m: Inbound): Promise<{ id: string; reply: boolean } | null> {
  const convo = await chat.openConversation(m.phone, m.name);
  // STOP typed, or the "Stop updates" button on a campaign message.
  const stop = m.buttonId === "campaign:stop" || (m.type === "text" && STOP.test(m.text));
  // Answering a campaign? Put that message in the chat first. Best effort: results must never cost a customer their reply.
  await campaignReply(m.phone, convo.id, stop).catch((e) => console.error("Campaign reply not counted:", e));
  const row = await chat.addMessage({
    conversationId: convo.id, direction: "in", sender: "customer", waMessageId: m.waMessageId,
    kind: m.type === "image" ? "image" : "text",
    body: m.type === "voice" ? "🎤 Voice note" : m.type === "other" ? (m.mediaId ? mediaLabel(m) : otherLabel(m)) : m.text,
    meta: {
      ...(m.buttonId ? { buttonId: m.buttonId } : {}),
      ...(m.mediaId ? { mediaId: m.mediaId } : {}),
      ...(m.replyTo ? { replyTo: m.replyTo } : {}),
      ...(m.type === "voice" ? { unsupported: "voice note" } : m.type === "other" ? { unsupported: m.what } : {}),
      ...(m.mediaId && m.type !== "image" ? { media: { kind: m.type === "voice" ? "audio" : m.what === "video" ? "video" : "file", mime: m.mime ?? "", name: m.fileName ?? "" } } : {}),
    },
  });
  // Keep a copy of any photo, video, voice note or file: Meta deletes them after a while.
  if (row && m.mediaId) {
    const id = row.id, mediaId = m.mediaId;
    after(() => keepInbound(id, mediaId).catch((e) => console.error("Could not keep the customer's file:", e)));
  }
  // Meta sent this message again, usually because an earlier try failed half way. Answer it if nobody has yet:
  // respond() itself does nothing when the chat is already answered.
  if (!row) return { id: convo.id, reply: m.type !== "other" && chat.botMayReply(await chat.getBotSettings(), convo.phone, convo.status) };
  if (stop) {
    await unsubscribeContact(m.phone);
    // Remember it in the chat too: the assistant then answers only real questions, never a bare "ok".
    await chat.patchState(convo.id, (st) => ({ ...st, optedOut: true }));
    const text = "Done. You will not get offers or updates from us on WhatsApp. If you ever need us, just send a message here.";
    const id = await whatsapp.text(m.phone, text).catch(() => "");
    await chat.addMessage({ conversationId: convo.id, direction: "out", sender: "system", kind: "text", body: text, waMessageId: id || undefined, status: id ? "sent" : "failed" });
    return { id: convo.id, reply: false };
  }
  // A sticker is a smile, not a question: no reply and no buzz.
  if (m.type === "other" && m.what === "sticker") return { id: convo.id, reply: false };
  const settings = await chat.getBotSettings();
  const reply = chat.botMayReply(settings, convo.phone, convo.status);
  // The owner's phone buzzes at once when nobody else will answer; when the assistant is answering, only if they asked for every message.
  // The buzz goes out after Meta has its answer, so a slow phone never delays the webhook.
  after(() => notifyOwner({
    kind: reply ? "chat" : "direct", tag: convo.id, url: `/assistant?c=${convo.id}`,
    title: convo.name || m.name || `+${m.phone}`,
    body: (row.kind === "image" ? `📷 ${row.body || "Photo"}` : row.body).slice(0, 160),
  }).catch(() => {}));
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
  const toAnswer = new Map<string, string>();
  try {
    for (const s of statuses) {
      // Campaign results are kept with the campaign: an undelivered offer is not something the owner must fix in a chat.
      if (await campaignStatus(s.waMessageId, s.status, s.error, s.code).catch(() => false) && s.status === "failed") continue;
      if (s.status === "failed") {
        // Accepted, then not delivered: the customer got nothing, so the owner must know.
        const why = s.error || "WhatsApp could not deliver it";
        const convoId = await chat.markFailed(s.waMessageId, why);
        // Keep Meta's reason, so a message that silently never arrived can always be explained.
        if (!convoId) console.error(`WhatsApp did not deliver ${s.waMessageId}: ${why} (code ${s.code ?? 0})`);
        await audit("whatsapp", "wa.failed", `${why} (code ${s.code ?? 0})`.slice(0, 300)).catch(() => {});
        const c = convoId ? await chat.getConversation(convoId) : null;
        if (c) await chat.updateConversation(c.id, { needsOwner: c.needsOwner.includes("Not delivered") ? c.needsOwner : [c.needsOwner, `Not delivered: ${why}`].filter(Boolean).join(" · ") });
      } else await chat.setMessageStatus(s.waMessageId, s.status);
    }
    for (const m of messages) {
      const r = await save(m);
      if (r?.reply) toAnswer.set(r.id, m.waMessageId);
    }
  } catch (e) {
    // Tell Meta to try again later: the message is not saved yet.
    console.error("WhatsApp webhook could not save:", e);
    return new Response("Temporarily unavailable", { status: 503 });
  }
  // Answer Meta straight away; the assistant writes its reply after the response has gone.
  for (const [id, waId] of toAnswer) {
    after(async () => {
      try {
        // Blue ticks and "typing…" reach the customer within a second, while the reply is being written.
        await whatsapp.seen(waId);
        await respond(id, whatsapp, { waitMs: 700 });
      } catch (e) {
        console.error("Assistant reply failed:", e);
        await audit("assistant", "chat.error", id).catch(() => {});
      }
    });
  }
  return Response.json({ ok: true });
}
