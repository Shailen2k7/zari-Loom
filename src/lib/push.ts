// Push notifications for the sales assistant app: the owner's phone buzzes when a customer needs them,
// even with the app closed. Standard Web Push (RFC 8291 + VAPID), done with Node's own crypto so the
// site needs no extra package. Server only.
import "server-only";
import crypto from "node:crypto";
import { check, list, readDb, sb, usingSupabase, writeDb } from "./store";

const PUBLIC = process.env.VAPID_PUBLIC_KEY || "";
const PRIVATE = process.env.VAPID_PRIVATE_KEY || "";
const SUBJECT = process.env.VAPID_SUBJECT || process.env.NEXT_PUBLIC_SITE_URL || process.env.URL || "https://zariloom.in";
export const pushConfigured = Boolean(PUBLIC && PRIVATE);
export const pushPublicKey = PUBLIC;

/** all: every customer message · important: only when the owner is needed (a question for them, an order, a chat they run) */
export type PushLevel = "all" | "important";
export interface PushSub { endpoint: string; p256dh: string; auth: string; level: PushLevel; device: string; createdAt: string }
export interface PushNote {
  /** needs: the assistant asked for the owner · order: a new order · direct: a customer wrote and nobody else will answer · chat: a customer wrote, the assistant is answering */
  kind: "needs" | "order" | "direct" | "chat" | "test";
  title: string; body: string;
  /** Conversation id: one notification per chat, updated in place. */
  tag: string;
  url: string;
}

// ---------- who to notify ----------
/* eslint-disable @typescript-eslint/no-explicit-any */
const toSub = (r: any): PushSub => ({ endpoint: r.endpoint, p256dh: r.p256dh, auth: r.auth, level: r.level === "all" ? "all" : "important", device: r.device ?? "", createdAt: r.created_at });
/* eslint-enable @typescript-eslint/no-explicit-any */

export async function listSubs(): Promise<PushSub[]> {
  if (usingSupabase) return list(await sb().from("push_subscriptions").select("*")).map(toSub);
  return readDb().pushSubs ?? [];
}
export async function saveSub(s: Omit<PushSub, "createdAt">) {
  if (usingSupabase) {
    check(await sb().from("push_subscriptions").upsert({ endpoint: s.endpoint, p256dh: s.p256dh, auth: s.auth, level: s.level, device: s.device }, { onConflict: "endpoint" }));
    return;
  }
  const db = readDb();
  db.pushSubs = [...(db.pushSubs ?? []).filter((x) => x.endpoint !== s.endpoint), { ...s, createdAt: new Date().toISOString() }].slice(-20);
  writeDb(db);
}
export async function removeSub(endpoint: string) {
  if (usingSupabase) { check(await sb().from("push_subscriptions").delete().eq("endpoint", endpoint)); return; }
  const db = readDb();
  db.pushSubs = (db.pushSubs ?? []).filter((x) => x.endpoint !== endpoint);
  writeDb(db);
}

// ---------- sending ----------
const b64u = (b: Buffer) => b.toString("base64url");
const hkdf = (salt: Buffer, ikm: Buffer, info: Buffer, len: number) => Buffer.from(crypto.hkdfSync("sha256", ikm, salt, info, len));

/** Signed pass that tells the push service who is sending (VAPID, RFC 8292). */
function vapidHeader(endpoint: string) {
  const pub = Buffer.from(PUBLIC, "base64url");
  const key = crypto.createPrivateKey({
    format: "jwk",
    key: { kty: "EC", crv: "P-256", d: PRIVATE, x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) },
  });
  const head = b64u(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64u(Buffer.from(JSON.stringify({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60,
    sub: SUBJECT.startsWith("http") || SUBJECT.startsWith("mailto:") ? SUBJECT : `mailto:${SUBJECT}`,
  })));
  const sig = crypto.sign("sha256", Buffer.from(`${head}.${claims}`), { key, dsaEncoding: "ieee-p1363" });
  return `vapid t=${head}.${claims}.${b64u(sig)}, k=${PUBLIC}`;
}

/** Encrypt the message so only that phone can read it (aes128gcm, RFC 8291). */
export function encryptPayload(sub: { p256dh: string; auth: string }, plain: Buffer) {
  const uaPublic = Buffer.from(sub.p256dh, "base64url");
  const authSecret = Buffer.from(sub.auth, "base64url");
  const ecdh = crypto.createECDH("prime256v1");
  const asPublic = ecdh.generateKeys();
  const shared = ecdh.computeSecret(uaPublic);
  const ikm = hkdf(authSecret, shared, Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]), 32);
  const salt = crypto.randomBytes(16);
  const cek = hkdf(salt, ikm, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hkdf(salt, ikm, Buffer.from("Content-Encoding: nonce\0"), 12);
  const cipher = crypto.createCipheriv("aes-128-gcm", cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([plain, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, body]);
}

async function sendOne(sub: PushSub, note: PushNote): Promise<"ok" | "gone" | "failed"> {
  try {
    const res = await fetch(sub.endpoint, {
      method: "POST",
      headers: {
        Authorization: vapidHeader(sub.endpoint),
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        TTL: note.kind === "chat" ? "600" : "86400",
        Urgency: note.kind === "chat" ? "normal" : "high",
        Topic: crypto.createHash("sha256").update(note.tag).digest("base64url").slice(0, 32),
      },
      body: new Uint8Array(encryptPayload(sub, Buffer.from(JSON.stringify(note)))),
      signal: AbortSignal.timeout(8000),
    });
    if (res.status === 404 || res.status === 410) return "gone";
    if (!res.ok) console.error("Push refused:", res.status, (await res.text().catch(() => "")).slice(0, 200));
    return res.ok ? "ok" : "failed";
  } catch (e) {
    console.error("Push failed:", e);
    return "failed";
  }
}

/** Tell the owner's devices. Never throws: a missed buzz must not break a chat. Returns how many devices were reached. */
export async function notifyOwner(note: PushNote, only?: string): Promise<number> {
  if (!pushConfigured) return 0;
  try {
    const subs = (await listSubs()).filter((s) => (only ? s.endpoint === only : note.kind !== "chat" || s.level === "all"));
    const results = await Promise.all(subs.map((s) => sendOne(s, note)));
    await Promise.all(subs.filter((_, i) => results[i] === "gone").map((s) => removeSub(s.endpoint).catch(() => {})));
    return results.filter((r) => r === "ok").length;
  } catch (e) {
    console.error("Push could not be sent:", e);
    return 0;
  }
}
