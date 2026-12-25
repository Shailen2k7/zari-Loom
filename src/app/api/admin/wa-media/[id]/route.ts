// A photo, video or voice note a customer sent, while its stored copy is still being made. Owner only.
import { currentAdmin } from "@/lib/session";
import { fetchMedia } from "@/lib/wa";

export const runtime = "nodejs";

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await currentAdmin())) return new Response("Please sign in.", { status: 401 });
  const media = await fetchMedia((await params).id);
  if (!media) return new Response("This file is no longer available.", { status: 404 });
  return new Response(new Uint8Array(media.data), { headers: { "Content-Type": media.mime, "Cache-Control": "private, max-age=3600" } });
}
