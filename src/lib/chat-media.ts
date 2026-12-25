// Photos, videos, voice notes and files in WhatsApp chats, kept in private storage.
// Meta deletes customer media after a while and its links need our token, so every file a customer sends
// is copied here at once. The owner's own uploads go straight from the browser to storage, so a big video
// never has to pass through the server.
import { randomUUID } from "node:crypto";
import * as chat from "./chat-store";
import { sb, usingSupabase } from "./store";
import { fetchMedia } from "./wa";

const BUCKET = "chat-media";
export const mediaReady = usingSupabase;

let bucket: Promise<void> | null = null;
function ensureBucket() {
  bucket ??= (async () => {
    const { error } = await sb().storage.createBucket(BUCKET, { public: false, fileSizeLimit: "50MB" });
    if (error && !/exist/i.test(error.message)) throw error;
  })().catch((e) => { bucket = null; throw e; });
  return bucket;
}

const EXT: Record<string, string> = {
  "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "video/mp4": "mp4", "video/3gpp": "3gp", "video/quicktime": "mov",
  "audio/ogg": "ogg", "audio/mpeg": "mp3", "audio/mp4": "m4a", "audio/aac": "aac", "audio/amr": "amr", "application/pdf": "pdf",
};
const ext = (mime: string, name = "") => EXT[mime.split(";")[0].trim()] || (name.match(/\.([a-z0-9]{1,5})$/i)?.[1] ?? "bin").toLowerCase();

/** A path we made ourselves: never a way to reach someone else's file. */
export const safePath = (p: string) => /^(in|out)\/[\w-]+(\/[\w-]+)?\.[a-z0-9]{1,5}$/.test(p);

/** Copy a customer's photo, video, voice note or file into storage, and remember where it is. */
export async function keepInbound(messageId: string, mediaId: string) {
  if (!usingSupabase || !mediaId) return;
  const media = await fetchMedia(mediaId);
  if (!media) return;
  await ensureBucket();
  const path = `in/${messageId}.${ext(media.mime)}`;
  const { error } = await sb().storage.from(BUCKET).upload(path, media.data, { contentType: media.mime, upsert: true, cacheControl: "31536000" });
  if (error) throw error;
  await chat.patchMessageMeta(messageId, { path, mime: media.mime, size: media.data.length });
}

/** A one-time address the owner's browser uploads a file to. */
export async function uploadTicket(conversationId: string, mime: string, name: string) {
  await ensureBucket();
  const path = `out/${conversationId.replace(/[^\w-]/g, "")}/${randomUUID()}.${ext(mime, name)}`;
  const { data, error } = await sb().storage.from(BUCKET).createSignedUploadUrl(path);
  if (error || !data) throw error ?? new Error("No upload address");
  return { path, url: data.signedUrl };
}

/** A short-lived link to a stored file: for the inbox, and for Meta to fetch a file the owner sends. */
export async function fileLink(path: string, seconds = 3600, download?: string) {
  const { data, error } = await sb().storage.from(BUCKET).createSignedUrl(path, seconds, download ? { download } : undefined);
  if (error || !data) throw error ?? new Error("No link");
  return data.signedUrl;
}

/** Size and type of an uploaded file, read from storage itself rather than trusted from the browser. */
export async function fileInfo(path: string): Promise<{ size: number; mime: string } | null> {
  const dir = path.slice(0, path.lastIndexOf("/")), name = path.slice(path.lastIndexOf("/") + 1);
  const { data } = await sb().storage.from(BUCKET).list(dir, { search: name, limit: 5 });
  const f = data?.find((x) => x.name === name);
  if (!f) return null;
  const meta = (f.metadata ?? {}) as { size?: number; mimetype?: string };
  return { size: Number(meta.size ?? 0), mime: String(meta.mimetype ?? "") };
}
