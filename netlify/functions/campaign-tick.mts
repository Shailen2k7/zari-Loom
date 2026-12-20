// Netlify runs this every two minutes during the Indian day. It only knocks on the store's own door;
// the store decides what to send (src/lib/campaigns.ts).
import crypto from "node:crypto";

export default async () => {
  const secret = process.env.SESSION_SECRET, base = process.env.URL;
  if (!secret || !base) return;
  const key = crypto.createHmac("sha256", secret).update("campaign-tick").digest("hex");
  const res = await fetch(`${base}/api/campaigns/tick`, { method: "POST", headers: { "x-tick-key": key }, signal: AbortSignal.timeout(28_000) });
  console.log("Campaign run:", res.status, (await res.text()).slice(0, 200));
};

// 04:00 to 14:59 UTC covers 10 am to 8 pm in India; the store checks the exact hours.
export const config = { schedule: "*/2 4-14 * * *" };
