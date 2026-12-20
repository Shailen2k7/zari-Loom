// Started every two minutes by netlify/functions/campaign-tick.mts. Sends the next few campaign messages.
import { runCampaigns, tickKey } from "@/lib/campaigns";
import { safeEqual } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request) {
  if (!safeEqual(req.headers.get("x-tick-key") ?? "", tickKey())) return new Response("Forbidden", { status: 403 });
  try {
    return Response.json(await runCampaigns());
  } catch (e) {
    console.error("Campaign run failed:", e);
    return Response.json({ error: "failed" }, { status: 500 });
  }
}
