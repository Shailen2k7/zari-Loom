import type { Metadata } from "next";
import { Inbox } from "@/components/admin/Inbox";
import { agentEnabled } from "@/lib/agent";
import * as chat from "@/lib/chat-store";
import { waMissing } from "@/lib/wa";

export const metadata: Metadata = { title: "Inbox" };

export default async function InboxPage() {
  const setup = { missing: waMissing(), ai: agentEnabled };
  try {
    const [conversations, settings] = await Promise.all([chat.listConversations(200), chat.getBotSettings()]);
    return <Inbox initial={{ conversations, settings, messages: [], open: "", setup }} />;
  } catch (e) {
    console.error("Inbox could not load:", e);
    return (
      <div>
        <header><p className="label text-amber">WhatsApp</p><h1 className="display mt-1 text-[1.9rem] leading-tight sm:text-[2.15rem]">Inbox</h1></header>
        <div className="mt-6 max-w-xl rounded-2xl border border-marigold/50 bg-marigold/10 p-5 text-sm leading-relaxed">
          <p className="font-semibold">One step left before the inbox can open</p>
          <p className="mt-1 text-muted">The database does not have the chat tables yet. In Supabase, open the SQL Editor, paste the file <span className="font-mono text-xs text-ink">RUN-THIS-IN-SUPABASE-FIRST.sql</span> from the WhatsApp assistant folder, and press Run. Then refresh this page.</p>
        </div>
      </div>
    );
  }
}
