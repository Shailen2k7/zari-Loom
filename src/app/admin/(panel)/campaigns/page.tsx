import { CampaignDesk } from "@/components/admin/CampaignDesk";
import { getBotSettings } from "@/lib/chat-store";
import { contactGroups, listCampaigns, listTemplates } from "@/lib/campaigns";
import { cardMedia, mediaSrc } from "@/lib/format";
import { listProducts } from "@/lib/store";
import { numberHealth, waConfigured } from "@/lib/wa";

export const maxDuration = 60;

export default async function CampaignsPage() {
  let data;
  try {
    const [campaigns, templates, groups, bot] = await Promise.all([listCampaigns(), listTemplates(), contactGroups(), getBotSettings()]);
    data = { campaigns, templates, groups, bot };
  } catch (e) {
    console.error("Campaigns could not load:", e);
  }
  const [products, health] = await Promise.all([listProducts(), waConfigured ? numberHealth().catch(() => null) : null]);
  return (
    <div>
      <header>
        <p className="label text-amber">WhatsApp</p>
        <h1 className="display mt-1 text-[1.9rem] leading-tight sm:text-[2.15rem]">Campaigns</h1>
      </header>
      {data ? (
        <CampaignDesk {...data} health={health} connected={waConfigured}
          pieces={products.filter((p) => p.media.length).reverse().map((p) => ({ code: p.code, name: p.name, price: p.price, image: mediaSrc(cardMedia(p)!, 480) }))} />
      ) : (
        <p role="alert" className="mt-6 max-w-2xl rounded-xl border border-marigold/50 bg-marigold/10 px-4 py-3 text-sm">
          Campaigns are not set up in the database yet. Open Supabase, SQL Editor, and run the file 2026-12-20-campaigns.sql once. Then reload this page.
        </p>
      )}
    </div>
  );
}
