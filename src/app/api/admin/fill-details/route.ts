// Fill in selling details (zari, motif, border, best for, styling) for a piece that was listed before
// the WhatsApp assistant existed. The AI looks at the piece's main photo. One piece per call.
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { revalidatePath } from "next/cache";
import { aiEnabled, draftFromPhoto } from "@/lib/ai";
import { mediaSrc } from "@/lib/format";
import { cleanDetails } from "@/lib/listing";
import { currentAdmin } from "@/lib/session";
import * as store from "@/lib/store";

export const runtime = "nodejs";
export const maxDuration = 30;

async function loadPhoto(src: string, origin: string): Promise<Buffer | null> {
  try {
    if (src.startsWith("/media/")) return fs.readFileSync(path.join(store.UPLOAD_DIR, path.basename(src)));
    const sb = process.env.NEXT_PUBLIC_SUPABASE_URL;
    // Only our own photo storage or our own site: never an arbitrary address.
    const url = /^https?:\/\//.test(src) ? (sb && src.startsWith(sb) ? src : null) : new URL(src, origin).toString();
    if (!url) return null;
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    return res.ok ? Buffer.from(await res.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

export async function POST(req: Request) {
  const who = await currentAdmin();
  if (!who) return Response.json({ error: "Please sign in again." }, { status: 401 });
  if (!aiEnabled) return Response.json({ error: "The AI key is not set, so details cannot be filled in." }, { status: 503 });
  try {
    const { code } = (await req.json()) as { code?: string };
    const p = await store.getProduct(String(code ?? ""));
    if (!p) return Response.json({ error: "Piece not found." }, { status: 404 });
    if (p.details?.bestFor?.length) return Response.json({ ok: true, skipped: true });
    if (!p.media[0]) return Response.json({ error: "This piece has no photo." }, { status: 400 });
    const raw = await loadPhoto(mediaSrc(p.media[0], 800), new URL(req.url).origin);
    if (!raw) return Response.json({ error: "Could not open the photo." }, { status: 502 });
    const jpeg = await sharp(raw).resize({ width: 1024, height: 1024, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer();
    const draft = await draftFromPhoto(jpeg);
    if (!draft) return Response.json({ error: "The AI could not read this photo. Try again." }, { status: 502 });
    // Only the selling details are taken: the name, price and description the owner already approved stay as they are.
    const details = { ...cleanDetails(draft, p.silkMark), ...(p.details ?? {}) };
    await store.updateProduct(p.code, { details });
    await store.audit(who, "product.details_filled", `${p.code} by AI`);
    revalidatePath("/admin", "layout");
    return Response.json({ ok: true, details });
  } catch (e) {
    console.error("Fill details failed:", e);
    return Response.json({ error: "Could not fill in this piece just now." }, { status: 500 });
  }
}
