import { AssistantApp } from "@/components/assistant/AssistantApp";
import { site } from "@/config/site";
import { agentEnabled } from "@/lib/agent";
import * as chat from "@/lib/chat-store";
import { pushPublicKey } from "@/lib/push";
import { waMissing } from "@/lib/wa";

export default async function AssistantPage({ searchParams }: { searchParams: Promise<{ c?: string }> }) {
  const initialOpen = String((await searchParams).c || "");
  const setup = { missing: waMissing(), ai: agentEnabled };
  try {
    const [conversations, settings] = await Promise.all([chat.listConversations(200), chat.getBotSettings()]);
    return <AssistantApp brand={site.brand} initialOpen={initialOpen} pushKey={pushPublicKey} initial={{ conversations, settings, messages: [], open: "", side: null, setup }} />;
  } catch (e) {
    console.error("Assistant could not load:", e);
    return (
      <main className="grid min-h-dvh place-items-center bg-deep px-6 text-cream">
        <div className="max-w-md">
          <p className="display text-3xl">One step left</p>
          <p className="mt-3 leading-relaxed text-cream/75">The database does not have the chat tables yet. In Supabase, open the SQL Editor, paste the file RUN-THIS-IN-SUPABASE-FIRST.sql from the WhatsApp assistant folder, and press Run. Then refresh this page.</p>
          <a href="/admin" className="mt-6 inline-block font-semibold text-marigold underline underline-offset-4">Back to the studio</a>
        </div>
      </main>
    );
  }
}
