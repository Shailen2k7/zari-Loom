// Turn the assistant app's notifications on or off for one device, or send it a test.
import { currentAdmin } from "@/lib/session";
import { notifyOwner, pushConfigured, removeSub, saveSub } from "@/lib/push";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED = /^https:\/\/([a-z0-9-]+\.)*(googleapis\.com|push\.apple\.com|mozilla\.com|mozaws\.net|windows\.com|microsoft\.com)\//i;

export async function POST(req: Request) {
  if (!(await currentAdmin())) return Response.json({ error: "Please sign in again." }, { status: 401 });
  if (!pushConfigured) return Response.json({ error: "Notifications are not set up on the server yet (the two VAPID keys are missing in Netlify)." }, { status: 503 });
  try {
    const b = (await req.json()) as { action?: string; endpoint?: string; p256dh?: string; auth?: string; level?: string; device?: string };
    const endpoint = String(b.endpoint || "");
    // Only real push services: the server will post to this address later.
    if (!ALLOWED.test(endpoint) || endpoint.length > 1000) return Response.json({ error: "This browser's notification address was not recognised." }, { status: 400 });
    if (b.action === "off") {
      await removeSub(endpoint);
      return Response.json({ ok: true });
    }
    if (b.action === "test") {
      const n = await notifyOwner({ kind: "test", tag: "test", url: "/assistant", title: "Notifications are working", body: "This is how a customer message will look on this device." }, endpoint);
      return n ? Response.json({ ok: true }) : Response.json({ error: "The test could not be delivered. Turn notifications off and on again." }, { status: 502 });
    }
    const p256dh = String(b.p256dh || ""), auth = String(b.auth || "");
    if (!/^[A-Za-z0-9_-]{80,100}$/.test(p256dh) || !/^[A-Za-z0-9_-]{16,40}$/.test(auth)) return Response.json({ error: "This browser sent an incomplete notification key." }, { status: 400 });
    await saveSub({ endpoint, p256dh, auth, level: b.level === "all" ? "all" : "important", device: String(b.device || "").slice(0, 80) });
    return Response.json({ ok: true });
  } catch (e) {
    console.error("Push settings failed:", e);
    return Response.json({ error: "Could not save. If this is new, run the notifications SQL file in Supabase first." }, { status: 500 });
  }
}
