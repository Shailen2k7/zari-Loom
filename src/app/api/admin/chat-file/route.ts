// Opens a photo, video, voice note or file from a chat. Owner only; the link it hands out lasts an hour.
import { fileLink, mediaReady, safePath } from "@/lib/chat-media";
import { currentAdmin } from "@/lib/session";

export const runtime = "nodejs";

export async function GET(req: Request) {
  if (!(await currentAdmin())) return new Response("Please sign in.", { status: 401 });
  const url = new URL(req.url);
  const path = url.searchParams.get("path") ?? "";
  if (!mediaReady || !safePath(path)) return new Response("Not found.", { status: 404 });
  const name = url.searchParams.get("download");
  try {
    return Response.redirect(await fileLink(path, 3600, name ? name.slice(0, 120) : undefined), 302);
  } catch {
    return new Response("This file is no longer available.", { status: 404 });
  }
}
