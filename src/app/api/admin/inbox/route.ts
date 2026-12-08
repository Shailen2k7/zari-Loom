// Data for the assistant window. It asks for this every second or two so new messages appear on their own.
import { agentEnabled } from "@/lib/agent";
import * as chat from "@/lib/chat-store";
import { cardMedia, mediaSrc } from "@/lib/format";
import { currentAdmin } from "@/lib/session";
import { getOrder, getProduct } from "@/lib/store";
import type { Conversation } from "@/lib/types";
import { waMissing } from "@/lib/wa";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** What the owner sees beside a chat: the pieces shown, the price offered on each, and the order if one was placed. */
async function sideInfo(c: Conversation | undefined) {
  if (!c) return null;
  const offers = c.state.offers ?? {};
  const codes = [...new Set([...(c.state.shown ?? []), ...Object.keys(offers)])].slice(-8).reverse();
  const [products, order] = await Promise.all([
    Promise.all(codes.map((code) => getProduct(code).catch(() => null))),
    c.state.orderId ? getOrder(c.state.orderId).catch(() => null) : Promise.resolve(null),
  ]);
  return {
    pieces: products.flatMap((p) => {
      if (!p) return [];
      const m = cardMedia(p);
      return [{ code: p.code, name: p.name, price: p.price, stock: p.stock, image: m ? mediaSrc(m, 320) : "", offer: offers[p.code]?.price ?? 0 }];
    }),
    order: order ? { id: order.id, total: order.total, paid: order.paymentStatus === "paid", items: order.items.length } : null,
    flags: (c.state.flagNotes ?? []).map((f) => f.note).slice(-4),
  };
}

export async function GET(req: Request) {
  if (!(await currentAdmin())) return Response.json({ error: "Please sign in again." }, { status: 401 });
  try {
    const open = new URL(req.url).searchParams.get("c") || "";
    const [conversations, settings, messages] = await Promise.all([
      chat.listConversations(200), chat.getBotSettings(), open ? chat.listMessages(open, 300) : Promise.resolve([]),
    ]);
    const opened = open ? conversations.find((c) => c.id === open) : undefined;
    // The chat on screen is read: clear its count here, so it never depends on a separate call succeeding.
    if (opened?.unread) {
      await chat.updateConversation(opened.id, { unread: 0 });
      opened.unread = 0;
    }
    const side = opened ? await sideInfo(opened) : null;
    return Response.json({
      conversations, settings, messages, open, side,
      setup: { missing: waMissing(), ai: agentEnabled },
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("Inbox load failed:", e);
    return Response.json({ error: "Could not load the chats. If this is new, run the WhatsApp SQL file in Supabase first." }, { status: 500 });
  }
}
