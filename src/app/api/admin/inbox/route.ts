// Inbox data for the dashboard. The inbox page asks for this every few seconds so new messages appear on their own.
import { agentEnabled } from "@/lib/agent";
import * as chat from "@/lib/chat-store";
import { currentAdmin } from "@/lib/session";
import { waMissing } from "@/lib/wa";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!(await currentAdmin())) return Response.json({ error: "Please sign in again." }, { status: 401 });
  try {
    const open = new URL(req.url).searchParams.get("c") || "";
    const [conversations, settings, messages] = await Promise.all([
      chat.listConversations(200), chat.getBotSettings(), open ? chat.listMessages(open, 300) : Promise.resolve([]),
    ]);
    return Response.json({
      conversations, settings, messages, open,
      setup: { missing: waMissing(), ai: agentEnabled },
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("Inbox load failed:", e);
    return Response.json({ error: "Could not load the inbox. If this is new, run the WhatsApp SQL file in Supabase first." }, { status: 500 });
  }
}
