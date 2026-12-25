"use client";
// The sales assistant, in its own full-screen window: every WhatsApp chat, what the AI said,
// what it showed and offered, and one tap to step in. Installs on a phone like an app.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { clearNeed, handBack, markRead, mediaTicket, ownerMedia, ownerReply, saveBot, simReset, simSend, takeOver, translateMessage } from "@/app/admin/inbox-actions";
import type { BotMode, ChatMessage, Conversation } from "@/lib/types";
import { AlertsSheet, useAlerts } from "./Alerts";

type Settings = { mode: BotMode; testNumbers: string[] };
type Setup = { missing: string[]; ai: boolean };
type Side = {
  pieces: { code: string; name: string; price: number; stock: number; image: string; offer: number }[];
  order: { id: string; total: number; paid: boolean; items: number } | null;
  flags: string[];
} | null;
type Data = { conversations: Conversation[]; settings: Settings; messages: ChatMessage[]; open: string; side: Side; setup: Setup; error?: string };
type Pending = { id: string; convoId: string; body: string; image: string; side: "in" | "out"; at: number; failed: string; progress?: number; file?: File };
type Toast = { id: string; convoId: string; title: string; body: string; urgent: boolean };
type Done = { ok: true } | { error: string };

const DAY = 24 * 60 * 60 * 1000;
/**
 * The app stays open for days, and every new upload replaces the server code its buttons talk to.
 * When a button hits code that no longer exists, reload once to pick up the new version, instead of failing quietly.
 */
function staleApp(e: unknown) {
  const text = e instanceof Error ? e.message : String(e ?? "");
  const stale = /server action|failed to find|unexpected response|deployment/i.test(text);
  if (stale && typeof window !== "undefined") {
    const last = Number(sessionStorage.getItem("zl-reloaded") || 0);
    if (Date.now() - last > 60_000) { sessionStorage.setItem("zl-reloaded", String(Date.now())); window.location.reload(); }
  }
  return stale;
}
const inr = (n: number) => "₹" + Math.round(n).toLocaleString("en-IN");
const isSim = (c: { phone: string }) => c.phone.startsWith("sim:");
/** Hindi in Latin letters (Hinglish) and common Indian-language words, so "Translate" shows only where it helps. */
const HINGLISH = /\b(hai|hain|kya|nahi|nahin|aap|aapka|aapki|mujhe|chahiye|karo|kariye|kijiye|hoon|hu|mein|bhi|toh|haan|acha|accha|theek|thik|kitna|kitne|kaise|kab|wala|wali|bhai|didi|ji|yeh|ye|woh|lekin|aur|matlab|batao|bataiye|dikhao|dikhaiye|kar|ho|tha|thi|raha|rahi|sakte|milega|kuch|sab|abhi|please ji)\b/i;
const notEnglish = (t: string) => /[^\u0000-\u024f\u2000-\u2bff\u{1F000}-\u{1FAFF}\ufe0f\u200d]/u.test(t) || HINGLISH.test(t);
const title = (c: Conversation) => (isSim(c) ? "Test chat" : c.name || prettyPhone(c.phone));
const prettyPhone = (p: string) => (p.startsWith("91") && p.length === 12 ? `+91 ${p.slice(2, 7)} ${p.slice(7)}` : `+${p}`);
const sameDay = (iso: string) => new Date(iso).toDateString() === new Date().toDateString();

function when(iso: string) {
  const d = new Date(iso), now = new Date();
  const mins = Math.floor((now.getTime() - d.getTime()) / 60000);
  if (mins < 1) return "now";
  if (mins < 60) return `${mins}m`;
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
  if (now.getTime() - d.getTime() < 6 * DAY) return d.toLocaleDateString("en-IN", { weekday: "short" });
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}
const clock = (iso: string | number) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
function dayLabel(iso: string) {
  const d = new Date(iso), now = new Date();
  if (d.toDateString() === now.toDateString()) return "Today";
  if (d.toDateString() === new Date(now.getTime() - DAY).toDateString()) return "Yesterday";
  return d.toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long" });
}

// A calm, light look: white surfaces, one indigo accent for the owner, soft violet for the assistant.
const btn = {
  primary: "inline-flex min-h-10 items-center justify-center gap-2 rounded-[10px] bg-[#5b5bd6] px-4 text-sm font-medium text-white transition hover:bg-[#4c4cc4] active:scale-[0.98] disabled:opacity-50",
  quiet: "inline-flex min-h-10 items-center justify-center gap-2 rounded-[10px] border border-[#e4e6ea] bg-white px-4 text-sm font-medium text-[#16171d] transition hover:bg-[#f7f7f9] active:scale-[0.98] disabled:opacity-50",
};

const Svg = ({ children, size = 20, w = 1.7 }: { children: React.ReactNode; size?: number; w?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={w} strokeLinecap="round" strokeLinejoin="round" aria-hidden>{children}</svg>
);
const I = {
  inbox: <><path d="M4 13.5V18a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4.5" /><path d="M4 13.5 6.4 5.6A2 2 0 0 1 8.3 4.2h7.4a2 2 0 0 1 1.9 1.4L20 13.5h-4.5l-1.2 2.2h-4.6l-1.2-2.2z" /></>,
  chats: <path d="M20 12a8 8 0 0 1-11.8 7L4 20l1.1-4A8 8 0 1 1 20 12z" />,
  spark: <><path d="M12 3.5l1.7 4.8 4.8 1.7-4.8 1.7L12 16.5l-1.7-4.8L5.5 10l4.8-1.7z" /><path d="M18.5 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z" /></>,
  flask: <><path d="M9 3h6M10 3v6l-5.2 8.6A2 2 0 0 0 6.5 20.6h11a2 2 0 0 0 1.7-3L14 9V3" /><path d="M7.5 15h9" /></>,
  bell: <><path d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2.5h-15z" /><path d="M10 21h4" /></>,
  dial: <><path d="M4 7h10M18 7h2M4 17h4M12 17h8" /><circle cx="16" cy="7" r="2" /><circle cx="10" cy="17" r="2" /></>,
  studio: <><rect x="4" y="4" width="7" height="7" rx="1.6" /><rect x="13" y="4" width="7" height="7" rx="1.6" /><rect x="4" y="13" width="7" height="7" rx="1.6" /><rect x="13" y="13" width="7" height="7" rx="1.6" /></>,
  back: <path d="M15 5l-7 7 7 7" />,
  info: <><circle cx="12" cy="12" r="8.5" /><path d="M12 11v5M12 7.8v.2" /></>,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="M20 20l-4.2-4.2" /></>,
  photo: <><rect x="3" y="5" width="18" height="14" rx="2.5" /><circle cx="9" cy="10.5" r="1.6" /><path d="M21 16l-5-5-8 8" /></>,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  up: <path d="M12 19V5M6 11l6-6 6 6" />,
  plus: <path d="M12 5v14M5 12h14" />,
  clip: <path d="M20.5 11.5l-8.2 8.2a5 5 0 0 1-7-7l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8" />,
  lock: <><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 1 1 8 0v3" /></>,
};

/** WhatsApp formatting: *bold*, _italic_, ~strike~ and links. Everything else is shown as typed. */
function Rich({ text }: { text: string }) {
  const parts = text.split(/(\*[^*\n]+\*|_[^_\n]+_|~[^~\n]+~|https?:\/\/[^\s]+)/g);
  return (
    <>
      {parts.map((p, i) => {
        if (/^\*[^*\n]+\*$/.test(p)) return <strong key={i} className="font-semibold">{p.slice(1, -1)}</strong>;
        if (/^_[^_\n]+_$/.test(p)) return <em key={i}>{p.slice(1, -1)}</em>;
        if (/^~[^~\n]+~$/.test(p)) return <s key={i} className="opacity-60">{p.slice(1, -1)}</s>;
        if (/^https?:\/\//.test(p)) return <a key={i} href={p} target="_blank" rel="noopener noreferrer" className="break-all underline underline-offset-2">{p}</a>;
        return <span key={i}>{p}</span>;
      })}
    </>
  );
}

/** Where the inbox finds a chat file: the stored copy, or Meta's while the copy is being made. */
const fileUrl = (m: ChatMessage, download = false) => {
  const path = typeof m.meta.path === "string" ? m.meta.path : "";
  const name = typeof (m.meta.media as { name?: string } | undefined)?.name === "string" ? (m.meta.media as { name: string }).name : "";
  if (path) return `/api/admin/chat-file?path=${encodeURIComponent(path)}${download ? `&download=${encodeURIComponent(name || "file")}` : ""}`;
  return typeof m.meta.mediaId === "string" ? `/api/admin/wa-media/${m.meta.mediaId}` : "";
};
/** Photos go out sharp but light: at most 1600 px on the long side, as JPEG (also turns iPhone HEIC into JPEG). */
function shrinkPhoto(file: File): Promise<File> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
      const cv = document.createElement("canvas");
      cv.width = Math.round(img.width * scale); cv.height = Math.round(img.height * scale);
      const g = cv.getContext("2d")!;
      g.fillStyle = "#fff"; g.fillRect(0, 0, cv.width, cv.height);
      g.drawImage(img, 0, 0, cv.width, cv.height);
      URL.revokeObjectURL(url);
      cv.toBlob((b) => (b ? resolve(new File([b], "photo.jpg", { type: "image/jpeg" })) : reject(new Error("photo"))), "image/jpeg", 0.86);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("photo")); };
    img.src = url;
  });
}
/** Upload to the one-time storage address, reporting progress, so a big video shows how far it has got. */
function putFile(url: string, file: Blob, onProgress: (pct: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.setRequestHeader("x-upsert", "false");
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.min(99, Math.round((e.loaded / e.total) * 100))); };
    xhr.onload = () => (xhr.status < 300 ? (onProgress(100), resolve()) : reject(new Error("The upload did not finish. Please try again.")));
    xhr.onerror = () => reject(new Error("The upload stopped. Check the internet and try again."));
    const form = new FormData();
    form.append("cacheControl", "31536000");
    form.append("", file);
    xhr.send(form);
  });
}
const LABEL = /^(🎥 Video|🎤 Voice note|📄 .*)$/u;
const kb = (n: unknown) => { const b = Number(n) || 0; return b > 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : b ? `${Math.max(1, Math.round(b / 1024))} KB` : ""; };

function Ticks({ status, light }: { status: string; light?: boolean }) {
  if (status === "failed") return <span className={`font-medium ${light ? "text-white" : "text-[#e5484d]"}`}>Not sent</span>;
  if (status === "sending") return <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-label="Sending"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" strokeLinecap="round" /></svg>;
  if (!status) return null;
  const two = status === "delivered" || status === "read";
  const read = status === "read";
  return (
    <svg width="16" height="11" viewBox="0 0 16 11" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"
      className={read ? (light ? "text-white" : "text-[#5b5bd6]") : ""} aria-label={status}>
      <path d="M1 6l3 3 6-7" />{two && <path d="M7 9l1 0 6-7" />}
    </svg>
  );
}

const modeText: Record<BotMode, { label: string; short: string; tone: string; dot: string }> = {
  off: { label: "AI is off", short: "AI off", tone: "bg-[#f1f2f4] text-[#4a4e57]", dot: "bg-[#a0a4ad]" },
  test: { label: "AI answers test numbers", short: "Testing", tone: "bg-[#fff6e0] text-[#8a5a00]", dot: "bg-[#f5a524]" },
  on: { label: "AI answers everyone", short: "AI on", tone: "bg-[#e9f7ef] text-[#1e7a4c]", dot: "bg-[#30a46c]" },
};

// Soft pastel initials, one colour per customer.
const PASTEL = [["#ffdcc7", "#8a3d12"], ["#d6ebff", "#1d4f86"], ["#d9f3e6", "#1d6a48"], ["#efe6ff", "#5b3aa0"], ["#ffe1ec", "#8c2752"], ["#fff1c7", "#7a5400"], ["#d9f4f7", "#11606b"]];
function Avatar({ c, size = 40 }: { c: Conversation; size?: number }) {
  const words = (isSim(c) ? "Test" : c.name.trim()).split(/\s+/).filter(Boolean);
  const letters = words.length ? (words[0][0] + (words[1]?.[0] ?? "")).toUpperCase() : "#";
  const [bg, fg] = isSim(c) ? ["#ededfc", "#4646c4"] : PASTEL[[...c.phone].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) % PASTEL.length, 3)];
  return (
    <span className="grid shrink-0 place-items-center rounded-full font-medium" aria-hidden
      style={{ width: size, height: size, fontSize: Math.round(size * 0.36), background: bg, color: fg }}>{letters}</span>
  );
}

/** Time and ticks sit inside the bubble, bottom right; a spacer keeps text from running under them. */
function Stamp({ at, status, over, light }: { at: string | number; status?: string; over?: boolean; light?: boolean }) {
  return (
    <span className={`absolute bottom-[6px] right-2.5 flex items-center gap-[3px] text-[0.6875rem] leading-none ${over ? "rounded-full bg-black/40 px-1.5 py-1 text-white" : light ? "text-white/75" : "text-[#9a9ea7]"}`}>
      {clock(at)}{status !== undefined && <Ticks status={status} light={light || over} />}
    </span>
  );
}

// ---------- one message ----------
function Bubble({ m, convoId, sim, first, onButton }: { m: ChatMessage; convoId: string; sim: boolean; first: boolean; onButton: (id: string, title: string) => void }) {
  const [en, setEn] = useState<string | null>(typeof m.meta.en === "string" ? m.meta.en : null);
  const [busy, setBusy] = useState(false);
  if (m.kind === "note") {
    return <li className="my-3 flex justify-center px-4"><span className="max-w-[88%] rounded-[10px] bg-[#f7f7f9] px-3 py-1.5 text-center text-[0.8125rem] leading-snug text-[#4a4e57] ring-1 ring-[#eceef1]">{m.body}</span></li>;
  }
  const mine = m.direction === "out";
  const owner = m.sender === "owner";
  const solid = mine && owner && m.kind !== "card";
  const image = m.kind === "image" || m.kind === "card"
    ? (typeof m.meta.image === "string" ? m.meta.image : typeof m.meta.dataUrl === "string" ? m.meta.dataUrl : fileUrl(m))
    : "";
  const media = m.meta.media && typeof m.meta.media === "object" ? (m.meta.media as { kind?: string; mime?: string; name?: string }) : null;
  const mediaSrc = media ? fileUrl(m) : "";
  const text = media && LABEL.test(m.body) ? "" : m.body;
  const buttons = Array.isArray(m.meta.buttons) ? (m.meta.buttons as string[]) : [];
  const code = typeof m.meta.code === "string" ? m.meta.code : "";
  const status = mine && !sim ? m.status : undefined;
  // Customer messages can be read in English with one tap (any language, including Hinglish).
  const foreign = !mine && m.kind === "text" && !m.meta.buttonId && m.body.trim().length > 3 && notEnglish(m.body);
  async function toEnglish() {
    setBusy(true);
    const r = await translateMessage(convoId, m.id).catch(() => null);
    if (r && "ok" in r) setEn(r.text);
    setBusy(false);
  }
  const shape = mine ? (first ? "rounded-[16px] rounded-br-[6px]" : "rounded-[16px] rounded-r-[6px]") : (first ? "rounded-[16px] rounded-bl-[6px]" : "rounded-[16px] rounded-l-[6px]");
  const tone = m.kind === "card" ? "bg-white ring-1 ring-[#e4e6ea]" : solid ? "bg-[#5b5bd6] text-white" : mine ? "bg-[#f3f2ff] text-[#16171d]" : "bg-[#f3f4f6] text-[#16171d]";
  const quote = solid ? "bg-white/15 text-white/85" : "bg-white/70 text-[#4a4e57]";
  return (
    <li className={`flex ${mine ? "justify-end" : "justify-start"} ${first ? "mt-3" : "mt-1"}`}>
      <div className={`max-w-[85%] sm:max-w-[64%] ${m.kind === "card" ? "w-[280px]" : ""}`}>
        {mine && first && (
          <p className={`mb-1 flex items-center gap-1 px-1 text-[0.6875rem] font-medium ${owner ? "justify-end text-[#4a4e57]" : "justify-end text-[#5b5bd6]"}`}>
            {owner ? "You" : <><Svg size={11} w={2.2}>{I.spark}</Svg>AI assistant</>}
          </p>
        )}
        <div className={`relative overflow-hidden ${shape} ${tone} ${m.kind === "card" ? "" : "p-[3px]"}`}>
          {m.meta.replyTo !== undefined && !m.meta.buttonId && !mine && <p className={`mx-0.5 mb-0.5 rounded-[10px] px-2.5 py-1 text-[0.75rem] ${quote}`}>Replying to an earlier message</p>}
          {image && (
            <div className="relative">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={image} alt={m.kind === "card" ? "Product photo" : "Photo"} loading="lazy" className={`block max-h-[340px] w-full bg-[#f3f4f6] object-contain ${m.kind === "card" ? "" : "rounded-[13px]"}`} />
              {!text && m.kind !== "card" && <Stamp at={m.createdAt} status={status} over />}
            </div>
          )}
          {media && mediaSrc && media.kind === "video" && (
            // eslint-disable-next-line jsx-a11y/media-has-caption
            <video src={mediaSrc} controls playsInline preload="metadata" className="block max-h-[360px] w-full min-w-[220px] rounded-[13px] bg-black" />
          )}
          {media && mediaSrc && media.kind === "audio" && (
            <audio src={mediaSrc} controls preload="metadata" className="block h-10 w-[260px] max-w-full" />
          )}
          {media && mediaSrc && media.kind === "file" && (
            <a href={fileUrl(m, true)} target="_blank" rel="noopener noreferrer" className={`flex min-w-[220px] items-center gap-3 rounded-[13px] px-2.5 py-2 ${solid ? "bg-white/15 hover:bg-white/20" : "bg-white/80 hover:bg-white"}`}>
              <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-[10px] text-[0.625rem] font-semibold uppercase ${solid ? "bg-white/20 text-white" : "bg-[#ededfc] text-[#4646c4]"}`}>{(media.name?.match(/\.(\w{1,4})$/)?.[1] ?? "file")}</span>
              <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{media.name || "File"}</span><span className={`block text-xs ${solid ? "text-white/70" : "text-[#878c96]"}`}>{[kb(m.meta.size), "Tap to open"].filter(Boolean).join(" · ")}</span></span>
            </a>
          )}
          {media && !mediaSrc && <p className="px-2.5 py-1.5 text-[0.9375rem]">{m.body}</p>}
          {media && mediaSrc && !text && <div className="relative h-6"><Stamp at={m.createdAt} status={status} light={solid} /></div>}
          {typeof m.meta.buttonId === "string" && !mine && (
            <p className={`mx-0.5 mb-0.5 rounded-[10px] px-2.5 py-1 text-[0.75rem] ${quote}`}>Tapped on the card for code {m.meta.buttonId.split(":")[1] ?? ""}</p>
          )}
          {(text || m.kind === "card") && (
            <div className={`relative whitespace-pre-wrap break-words text-[0.9375rem] leading-[1.45] ${m.kind === "card" ? "px-3.5 pb-2 pt-2.5" : "px-2.5 pb-1.5 pt-1.5"}`}>
              <Rich text={text} />
              {typeof m.meta.footer === "string" && <span className="mt-1 block text-[0.8125rem] text-[#878c96]">{m.meta.footer}</span>}
              <span className={`inline-block h-3 align-baseline ${status !== undefined ? "w-[72px]" : "w-[50px]"}`} aria-hidden />
              <Stamp at={m.createdAt} status={status} light={solid} />
            </div>
          )}
          {m.kind === "card" && buttons.length > 0 && (
            <div className={`grid border-t border-[#eceef1] ${buttons.length > 1 ? "grid-cols-2 divide-x divide-[#eceef1]" : ""}`}>
              {buttons.map((b, i) => {
                const cls = "flex min-h-[42px] w-full items-center justify-center px-2 text-[0.875rem] font-medium text-[#4646c4]";
                return sim
                  ? <button key={b} type="button" onClick={() => onButton(`${i === 0 ? "buy" : "photos"}:${code}`, b)} className={`${cls} hover:bg-[#f7f7f9]`}>{b}</button>
                  : <span key={b} className={cls}>{b}</span>;
              })}
            </div>
          )}
        </div>
        {en && <p className="mt-1 rounded-[12px] bg-white px-3 py-2 text-[0.8125rem] leading-relaxed text-[#4a4e57] ring-1 ring-[#eceef1]"><span className="font-medium text-[#16171d]">English:</span> {en}</p>}
        {((m.status === "failed" && typeof m.meta.error === "string") || (foreign && !en)) && (
          <p className={`mt-1 flex items-center gap-1.5 px-1 text-[0.6875rem] text-[#878c96] ${mine ? "justify-end" : ""}`}>
            {m.status === "failed" && typeof m.meta.error === "string" && <span className="max-w-[18rem] truncate text-[#e5484d]" title={m.meta.error}>{m.meta.error}</span>}
            {foreign && !en && <button type="button" onClick={toEnglish} disabled={busy} className="font-medium text-[#5b5bd6] hover:underline">{busy ? "Translating…" : "Translate"}</button>}
          </p>
        )}
      </div>
    </li>
  );
}

/** A message the owner just sent, shown at once while the server catches up. */
function PendingBubble({ p, onRetry }: { p: Pending; onRetry: () => void }) {
  const mine = p.side === "out";
  return (
    <li className={`mt-1 flex ${mine ? "justify-end" : "justify-start"}`}>
      <div className="max-w-[85%] sm:max-w-[64%]">
        <div className={`relative overflow-hidden rounded-[16px] p-[3px] ${mine ? "rounded-br-[6px] bg-[#5b5bd6] text-white" : "rounded-bl-[6px] bg-[#f3f4f6] text-[#16171d]"} ${p.failed ? "opacity-60" : ""}`}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {p.image && <img src={p.image} alt="Photo" className="block max-h-[340px] w-full rounded-[13px] bg-[#f3f4f6] object-contain" />}
          <div className="relative whitespace-pre-wrap break-words px-2.5 pb-1.5 pt-1.5 text-[0.9375rem] leading-[1.45]">
            {p.body}{p.progress !== undefined && !p.failed && <span className={`ml-1 text-xs ${mine ? "text-white/75" : "text-[#878c96]"}`}>{p.progress < 100 ? `Uploading ${p.progress}%` : "Sending…"}</span>}<span className="inline-block h-3 w-[72px]" aria-hidden />
            <Stamp at={p.at} status={p.failed ? "" : "sending"} light={mine} />
          </div>
        </div>
        {p.failed && (
          <p className={`mt-1 flex items-center gap-1.5 px-1 text-[0.6875rem] ${mine ? "justify-end" : ""}`}>
            <span className="font-medium text-[#e5484d]">{p.failed}</span>
            <button type="button" onClick={onRetry} className="font-medium text-[#5b5bd6] hover:underline">{p.file ? "Try again" : "Edit and resend"}</button>
          </p>
        )}
      </div>
    </li>
  );
}

// ---------- who the assistant answers ----------
function BotSettings({ settings, onClose, onSaved }: { settings: Settings; onClose: () => void; onSaved: (s: Settings) => void }) {
  const [mode, setMode] = useState<BotMode>(settings.mode);
  const [nums, setNums] = useState(settings.testNumbers.map((n) => `+${n}`).join("\n"));
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const options: { v: BotMode; t: string; d: string }[] = [
    { v: "off", t: "Off", d: "Messages are saved here. The assistant never replies; you answer every chat." },
    { v: "test", t: "Test numbers only", d: "The assistant replies only to the numbers below. Everyone else waits for you." },
    { v: "on", t: "Live for everyone", d: "The assistant replies to every customer, day and night. You can take over any chat." },
  ];
  async function save() {
    setBusy(true);
    const list = nums.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
    const r = await saveBot(mode, list).catch(() => ({ error: "Could not save. Check the internet and try again." }));
    setBusy(false);
    if ("error" in r) return setErr(r.error);
    onSaved({ mode, testNumbers: list.map((n) => { const d = n.replace(/\D/g, ""); return d.length === 10 ? "91" + d : d; }) });
    onClose();
  }
  return (
    <div className="fixed inset-0 z-[70] grid place-items-end bg-[#16171d]/30 sm:place-items-center" role="dialog" aria-modal="true" aria-label="Assistant settings" onClick={onClose}>
      <div className="pop-in max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-[20px] bg-white p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] shadow-[0_24px_64px_rgb(22_23_29/0.18)] sm:rounded-[20px] sm:p-6" onClick={(e) => e.stopPropagation()}>
        <h2 className="text-lg font-semibold text-[#16171d]">Who the assistant answers</h2>
        <p className="mt-1 text-sm text-[#878c96]">Every message is always saved here, whichever you choose.</p>
        <div className="mt-4 grid gap-2">
          {options.map((o) => (
            <label key={o.v} className={`flex cursor-pointer gap-3 rounded-[12px] border p-3.5 transition ${mode === o.v ? "border-[#5b5bd6] bg-[#f5f5fe]" : "border-[#e4e6ea] hover:border-[#c9c9f3]"}`}>
              <input type="radio" name="mode" checked={mode === o.v} onChange={() => { setMode(o.v); setErr(""); }} className="mt-1 h-4 w-4 accent-[#5b5bd6]" />
              <span><span className="block text-sm font-medium text-[#16171d]">{o.t}</span><span className="block text-xs leading-relaxed text-[#878c96]">{o.d}</span></span>
            </label>
          ))}
        </div>
        {mode === "test" && (
          <label className="mt-4 block">
            <span className="mb-1.5 block text-xs font-medium text-[#4a4e57]">Test numbers, one per line</span>
            <textarea value={nums} onChange={(e) => setNums(e.target.value)} rows={3} className="w-full rounded-[10px] border border-[#e4e6ea] bg-white px-3 py-2.5 font-mono text-sm text-[#16171d] outline-none focus:border-[#5b5bd6] focus:ring-4 focus:ring-[#5b5bd6]/10" placeholder={"+91 98765 43210"} />
            <span className="mt-1 block text-xs leading-relaxed text-[#878c96]">Use the WhatsApp number with country code. Add your own, save, then message the store number from that phone.</span>
          </label>
        )}
        {mode === "on" && settings.mode !== "on" && (
          <p className="mt-4 rounded-[12px] bg-[#fff6e0] px-3.5 py-2.5 text-sm text-[#8a5a00]">From the moment you save, the assistant will reply to every customer who writes in.</p>
        )}
        {err && <p role="alert" className="mt-3 text-sm font-medium text-[#e5484d]">{err}</p>}
        <div className="mt-5 flex gap-2">
          <button type="button" onClick={onClose} disabled={busy} className={`${btn.quiet} !min-h-11 flex-1`}>Cancel</button>
          <button type="button" onClick={save} disabled={busy} className={`${btn.primary} !min-h-11 flex-1`}>{busy ? "Saving…" : "Save"}</button>
        </div>
      </div>
    </div>
  );
}

// ---------- beside the chat: who this is, what they were shown, the order ----------
const card = "rounded-[12px] bg-white p-3.5 ring-1 ring-[#eceef1]";
const label = "text-[0.6875rem] font-medium text-[#878c96]";
function SidePanel({ convo, side, answers, onClose }: { convo: Conversation; side: Side; answers: boolean; onClose?: () => void }) {
  const sim = isSim(convo);
  const left = convo.lastInboundAt ? DAY - (Date.now() - new Date(convo.lastInboundAt).getTime()) : 0;
  const hours = Math.max(0, Math.floor(left / 3600000)), mins = Math.max(0, Math.floor((left % 3600000) / 60000));
  return (
    <div className="flex h-full min-h-0 flex-col bg-[#fafafb]">
      <div className="flex h-[60px] shrink-0 items-center justify-between border-b border-[#eceef1] px-4">
        <p className="text-sm font-semibold text-[#16171d]">Details</p>
        {onClose && <button type="button" onClick={onClose} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-[10px] text-[#878c96] hover:bg-[#f1f2f4]"><Svg size={18} w={2}>{I.close}</Svg></button>}
      </div>
      <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-4">
        <div className={`${card} flex flex-col items-center text-center`}>
          <Avatar c={convo} size={56} />
          <p className="mt-2.5 text-base font-semibold text-[#16171d]">{title(convo)}</p>
          {sim ? <p className="mt-0.5 text-xs text-[#878c96]">You, pretending to be a customer</p>
            : <a href={`https://wa.me/${convo.phone}`} target="_blank" rel="noopener noreferrer" className="mt-0.5 text-xs font-medium text-[#5b5bd6] hover:underline">{prettyPhone(convo.phone)}</a>}
          <div className="mt-2.5 flex flex-wrap justify-center gap-1.5">
            <span className={`rounded-full px-2.5 py-0.5 text-[0.6875rem] font-medium ${convo.status === "human" ? "bg-[#ededfc] text-[#4646c4]" : answers ? "bg-[#f3f2ff] text-[#5b5bd6]" : "bg-[#fff1e3] text-[#9a5410]"}`}>{convo.status === "human" ? "You are replying" : answers ? "AI is replying" : "Waiting for you"}</span>
            {convo.language && <span className="rounded-full bg-[#f1f2f4] px-2.5 py-0.5 text-[0.6875rem] font-medium text-[#4a4e57]">{convo.language}</span>}
          </div>
        </div>

        {!sim && (
          <section className={card}>
            <p className={label}>Free reply window</p>
            {left > 0 ? (
              <>
                <p className="mt-0.5 text-[0.9375rem] font-semibold text-[#16171d]">{hours ? `${hours}h ` : ""}{mins}m left</p>
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[#eceef1]"><div className="h-full rounded-full bg-[#30a46c]" style={{ width: `${Math.min(100, (left / DAY) * 100)}%` }} /></div>
                <p className="mt-2 text-xs leading-relaxed text-[#878c96]">WhatsApp resets this each time the customer writes.</p>
              </>
            ) : <p className="mt-0.5 text-xs leading-relaxed text-[#878c96]">Closed. The customer last wrote more than 24 hours ago, so a free reply is not allowed until they write again.</p>}
          </section>
        )}

        {side?.order && (
          <section className={card}>
            <p className={label}>Order from this chat</p>
            <p className="mt-0.5 text-xl font-semibold text-[#16171d]">{inr(side.order.total)}</p>
            <p className="mt-0.5 text-xs text-[#878c96]">{side.order.id} · {side.order.items} {side.order.items === 1 ? "piece" : "pieces"}</p>
            <div className="mt-2.5 flex items-center justify-between gap-2">
              <span className={`rounded-full px-2.5 py-0.5 text-[0.6875rem] font-medium ${side.order.paid ? "bg-[#e9f7ef] text-[#1e7a4c]" : "bg-[#fff1e3] text-[#9a5410]"}`}>{side.order.paid ? "Paid" : "Waiting for payment"}</span>
              <a href="/admin/orders" className="text-xs font-medium text-[#5b5bd6] hover:underline">Open orders</a>
            </div>
          </section>
        )}

        <section className={card}>
          <p className={label}>Pieces shown{side?.pieces.length ? ` · ${side.pieces.length}` : ""}</p>
          {!side?.pieces.length ? <p className="mt-1 text-xs leading-relaxed text-[#878c96]">Nothing yet. Pieces the assistant shows this customer, and any special price it offers, appear here.</p> : (
            <ul className="mt-2 divide-y divide-[#f1f2f4]">
              {side.pieces.map((p) => (
                <li key={p.code} className="flex gap-3 py-2 first:pt-0 last:pb-0">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {p.image ? <img src={p.image} alt="" loading="lazy" className="h-16 w-12 shrink-0 rounded-[8px] bg-[#f3f4f6] object-contain" /> : <span className="h-16 w-12 shrink-0 rounded-[8px] bg-[#f3f4f6]" />}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[0.8125rem] font-medium text-[#16171d]">{p.name}</p>
                    <p className="text-[0.6875rem] text-[#878c96]">#{p.code} · {p.stock > 0 ? (p.stock === 1 ? "1 left" : `${p.stock} in stock`) : "Sold out"}</p>
                    <p className="mt-1 flex flex-wrap items-center gap-1.5 text-[0.8125rem]">
                      <span className={p.offer && p.offer < p.price ? "text-[#878c96] line-through" : "font-medium text-[#16171d]"}>{inr(p.price)}</span>
                      {p.offer > 0 && p.offer < p.price && <span className="rounded-full bg-[#ededfc] px-2 py-0.5 text-[0.6875rem] font-medium text-[#4646c4]">Offered {inr(p.offer)}</span>}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        {Boolean(side?.flags.length) && (
          <section className={card}>
            <p className={label}>{convo.needsOwner ? "The assistant asked you" : "Earlier requests (dealt with)"}</p>
            <ul className="mt-2 space-y-1.5">
              {side!.flags.map((f, i) => <li key={i} className="rounded-[10px] bg-[#fff6ec] px-3 py-2 text-xs leading-relaxed text-[#8a4b0f]">{f}</li>)}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}

// ---------- the app ----------
export function AssistantApp({ initial, brand = "Zari & Loom", initialOpen = "", pushKey = "" }: { initial: Data; brand?: string; initialOpen?: string; pushKey?: string }) {
  const [data, setData] = useState<Data>(initial);
  const [open, setOpen] = useState<string>("");
  const [filter, setFilter] = useState<"all" | "unread" | "needs" | "mine">("all");
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState("");
  const [msg, setMsg] = useState("");
  const [sheet, setSheet] = useState<"" | "mode" | "alerts">("");
  const [showSide, setShowSide] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Pending[]>([]);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const alerts = useAlerts(pushKey);
  const openRef = useRef(open);
  openRef.current = open;
  const fastRef = useRef(false);
  const seen = useRef<Map<string, { unread: number; need: string }> | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const [a] = brand.split("&").map((s) => s.trim());

  const cleared = useRef(new Map<string, number>());
  const load = useCallback(async (id = openRef.current) => {
    try {
      const res = await fetch(`/api/admin/inbox${id ? `?c=${encodeURIComponent(id)}` : ""}`, { cache: "no-store" });
      if (res.status === 401) { window.location.href = "/admin/login?next=/assistant"; return; }
      const json = (await res.json()) as Data;
      if (!res.ok) return setMsg(json.error || "Could not load the chats.");
      // A poll that left before "Done" was pressed must not bring the flag back.
      for (const c of json.conversations) {
        const t = cleared.current.get(c.id);
        if (t && Date.now() - t < 15_000) c.needsOwner = "";
      }
      // Ignore an answer for a chat the owner has already left.
      if ((json.open || "") === openRef.current) setData(json);
      else setData((d) => ({ ...d, conversations: json.conversations, settings: json.settings }));
    } catch { /* offline for a moment: the next tick tries again */ }
  }, []);

  // New messages appear on their own. Ask every second while a reply is on its way, every two otherwise.
  useEffect(() => {
    let stop = false, timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      if (document.visibilityState === "visible") await load();
      if (!stop) timer = setTimeout(tick, fastRef.current ? 1000 : 2000);
    };
    timer = setTimeout(tick, 1000);
    const wake = () => { if (document.visibilityState === "visible") load(); };
    document.addEventListener("visibilitychange", wake);
    return () => { stop = true; clearTimeout(timer); document.removeEventListener("visibilitychange", wake); };
  }, [load]);

  const choose = useCallback((id: string) => {
    setOpen(id); setDraft(""); setMsg(""); setShowSide(false);
    setData((d) => ({ ...d, messages: d.open === id ? d.messages : [], side: d.open === id ? d.side : null, conversations: d.conversations.map((c) => (c.id === id ? { ...c, unread: 0 } : c)) }));
    openRef.current = id;
    load(id);
    if (id) markRead(id).catch(() => {});
  }, [load]);

  // Opened from a notification: go straight to that chat.
  useEffect(() => {
    if (initialOpen && initial.conversations.some((c) => c.id === initialOpen)) choose(initialOpen);
    if (!("serviceWorker" in navigator)) return;
    const onMessage = (e: MessageEvent) => {
      if (e.data?.type === "open" && typeof e.data.url === "string") {
        const id = new URL(e.data.url, window.location.origin).searchParams.get("c");
        if (id) choose(id);
      }
      if (e.data?.type === "push") load();
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const convo = data.conversations.find((c) => c.id === open) ?? null;
  const messages = data.open === open ? data.messages : [];
  const sim = convo ? isSim(convo) : false;
  // A sent message stays on screen from the instant it is sent; it steps aside once the saved copy arrives.
  const waiting = pending.filter((p) => p.convoId === open && !messages.some((m) => m.direction === p.side && m.body === p.body && new Date(m.createdAt).getTime() > p.at - 5000));
  const count = messages.length + waiting.length;
  useEffect(() => { endRef.current?.scrollIntoView({ block: "end" }); }, [count, open]);

  // A chat that is open on screen counts as read.
  const openUnread = convo?.unread ?? 0;
  useEffect(() => {
    if (!open || !openUnread) return;
    setData((d) => ({ ...d, conversations: d.conversations.map((c) => (c.id === open ? { ...c, unread: 0 } : c)) }));
    markRead(open).catch(() => {});
  }, [open, openUnread]);

  const real = useMemo(() => data.conversations.filter((c) => !isSim(c)), [data.conversations]);
  const needs = useMemo(() => real.filter((c) => c.needsOwner || (c.status === "human" && c.unread > 0)), [real]);
  const botAnswers = (c: Conversation) => data.settings.mode === "on" || (data.settings.mode === "test" && data.settings.testNumbers.includes(c.phone));

  // Something new while the owner is looking elsewhere: a chime, a small card, and the count on the tab and app icon.
  useEffect(() => {
    const now = new Map(real.map((c) => [c.id, { unread: c.unread, need: c.needsOwner }]));
    const before = seen.current;
    seen.current = now;
    if (!before) return;
    const fresh: Toast[] = [];
    for (const c of real) {
      const was = before.get(c.id);
      const here = c.id === openRef.current && document.visibilityState === "visible";
      const newNeed = Boolean(c.needsOwner) && c.needsOwner !== (was?.need ?? "");
      const newMsg = c.unread > (was?.unread ?? 0);
      if (here || (!newNeed && !newMsg)) continue;
      fresh.push({ id: `${c.id}-${Date.now()}`, convoId: c.id, title: newNeed ? `Needs you · ${title(c)}` : title(c), body: newNeed ? c.needsOwner : c.lastPreview, urgent: newNeed || c.status === "human" });
    }
    if (!fresh.length) return;
    alerts.chime(fresh.some((t) => t.urgent));
    setToasts((t) => [...t.filter((x) => !fresh.some((f) => f.convoId === x.convoId)), ...fresh].slice(-3));
    fresh.forEach((f) => setTimeout(() => setToasts((t) => t.filter((x) => x.id !== f.id)), 7000));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [real]);
  useEffect(() => {
    const n = needs.length;
    document.title = `${n ? `(${n}) ` : ""}Sales assistant · ${brand}`;
    const nav = navigator as Navigator & { setAppBadge?: (n: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    if (n) nav.setAppBadge?.(n).catch(() => {}); else nav.clearAppBadge?.().catch(() => {});
  }, [needs.length, brand]);

  const act = async (fn: () => Promise<Done>) => {
    setBusy(true); setMsg("");
    const r = await fn().catch((e: unknown) => (staleApp(e) ? { error: "" } : { error: "That did not work. Check the internet and try again." }));
    if ("error" in r && r.error) setMsg(r.error);
    await load();
    setBusy(false);
  };
  /** Mark a chat's "Needs you" as dealt with: it goes from the screen at once, and stays gone while the server catches up. */
  function done(id: string) {
    cleared.current.set(id, Date.now());
    setData((d) => ({ ...d, conversations: d.conversations.map((c) => (c.id === id ? { ...c, needsOwner: "" } : c)) }));
    act(() => clearNeed(id));
  }

  /** Show the message at once, then send it. Several can be on their way at the same time. */
  async function deliver(p: Pending, fn: () => Promise<Done | { ok: true; id: string }>) {
    setPending((list) => [...list, p]);
    setMsg("");
    const r = await fn().catch((e: unknown) => ({ error: staleApp(e) ? "The app was just updated. Reloading…" : e instanceof Error && /upload/i.test(e.message) ? e.message : "Not sent. Check the internet." }));
    if ("error" in r) return setPending((list) => list.map((x) => (x.id === p.id ? { ...x, failed: r.error } : x)));
    await load();
    setPending((list) => list.filter((x) => x.id !== p.id));
  }
  const fresh = (body: string, image = ""): Pending => ({ id: `p${Date.now()}${Math.random().toString(36).slice(2, 6)}`, convoId: open, body, image, side: sim ? "in" : "out", at: Date.now(), failed: "" });
  function send() {
    const text = draft.trim();
    if (!text || !convo) return;
    setDraft("");
    if (boxRef.current) boxRef.current.style.height = "";
    if (sim) deliver(fresh(text), () => simSend({ text }));
    else deliver(fresh(text), () => ownerReply(convo.id, text));
  }
  function tapButton(id: string, label: string) {
    deliver(fresh(label), () => simSend({ buttonId: id, buttonTitle: label }));
  }
  async function openTest() {
    const existing = data.conversations.find((c) => c.phone === "sim:owner");
    if (existing) return choose(existing.id);
    setBusy(true);
    const r = await simReset().catch(() => ({ error: "Could not open the test chat." }));
    setBusy(false);
    if ("error" in r) return setMsg(r.error);
    await load(r.id);
    choose(r.id);
  }
  function attach(file: File | undefined) {
    if (!file || !file.type.startsWith("image/")) return;
    const reader = new FileReader();
    reader.onload = () => {
      // Shrink the photo in the browser so the test chat stays light.
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, 1024 / Math.max(img.width, img.height));
        const cv = document.createElement("canvas");
        cv.width = Math.round(img.width * scale); cv.height = Math.round(img.height * scale);
        cv.getContext("2d")!.drawImage(img, 0, 0, cv.width, cv.height);
        const dataUrl = cv.toDataURL("image/jpeg", 0.8);
        const text = draft.trim();
        setDraft("");
        deliver(fresh(text, dataUrl), () => simSend({ dataUrl, text }));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  }

  /** Send a photo, video or file to the customer: it goes from this browser straight into storage, then to WhatsApp. */
  function sendFile(file: File | undefined, captionText?: string) {
    if (!file || !convo || sim) return;
    if (file.size > 50 * 1024 * 1024) return setMsg("That file is over 50 MB. WhatsApp cannot send it; try a shorter video or a smaller file.");
    const caption = captionText ?? draft.trim();
    if (captionText === undefined) { setDraft(""); if (boxRef.current) boxRef.current.style.height = ""; }
    const isImage = /^image\/(jpeg|png|webp|heic|heif)$/i.test(file.type);
    const label = caption || (isImage ? "" : file.type.startsWith("video/") ? "🎥 Video" : `📄 ${file.name}`);
    const p: Pending = { ...fresh(label, isImage ? URL.createObjectURL(file) : ""), progress: 0, file };
    const id = convo.id;
    deliver(p, async () => {
      const ready = isImage ? await shrinkPhoto(file).catch(() => file) : file;
      const name = isImage && ready !== file ? file.name.replace(/\.\w+$/, "") + ".jpg" : file.name;
      const t = await mediaTicket(id, ready.type, name, ready.size);
      if ("error" in t) return t;
      await putFile(t.url, ready, (n) => setPending((l) => l.map((x) => (x.id === p.id ? { ...x, progress: n } : x))));
      return ownerMedia(id, t.path, name, caption);
    });
  }

  const list = useMemo(() => {
    const base = filter === "unread" ? real.filter((c) => c.unread > 0) : filter === "needs" ? needs : filter === "mine" ? real.filter((c) => c.status === "human") : data.conversations;
    const q = query.trim().toLowerCase();
    if (!q) return base;
    const digits = q.replace(/\D/g, "");
    return base.filter((c) => title(c).toLowerCase().includes(q) || c.lastPreview.toLowerCase().includes(q) || (digits.length > 2 && c.phone.includes(digits)));
  }, [filter, needs, real, data.conversations, query]);

  const mode = modeText[data.settings.mode];
  const windowOpen = convo?.lastInboundAt ? Date.now() - new Date(convo.lastInboundAt).getTime() < DAY : false;
  const last = messages.filter((m) => m.kind !== "note").at(-1);
  const answering = Boolean(convo && convo.status === "ai" && (sim || botAnswers(convo)));
  const typing = answering && ((last?.direction === "in" && Date.now() - new Date(last.createdAt).getTime() < 90_000) || waiting.some((p) => p.side === "in" && !p.failed));
  fastRef.current = typing || pending.some((p) => !p.failed);
  const setupMissing = data.setup.missing.length > 0 || !data.setup.ai;
  const stats = [
    { n: real.filter((c) => sameDay(c.lastMessageAt)).length, l: "Chats today" },
    { n: real.filter((c) => c.state?.orderId).length, l: "Orders taken" },
    { n: needs.length, l: "Need you", hot: needs.length > 0 },
  ];
  const alertsOff = alerts.status !== "on";

  const railBtn = (on: boolean) => `relative grid h-10 w-10 place-items-center rounded-[10px] transition ${on ? "bg-[#ededfc] text-[#4646c4]" : "text-[#878c96] hover:bg-[#eef0f3] hover:text-[#16171d]"}`;
  const iconBtn = "relative grid h-10 w-10 place-items-center rounded-[10px] text-[#4a4e57] transition hover:bg-[#f1f2f4]";
  const initials = brand.split("&").map((s) => s.trim()[0] ?? "").join("").slice(0, 2).toUpperCase() || a[0];
  const dot = (cls: string) => <span className={`absolute right-1.5 top-1.5 h-2 w-2 rounded-full ring-2 ring-white ${cls}`} />;
  let lastDay = "";
  return (
    <div className="assistant-ui flex h-dvh overflow-hidden bg-white text-[#16171d] antialiased">
      {/* rail: computer only */}
      <nav aria-label="Sales assistant" className="hidden w-[64px] shrink-0 flex-col items-center gap-1.5 border-r border-[#eceef1] bg-[#f7f7f9] py-3 lg:flex">
        <span className="mb-3 grid h-9 w-9 place-items-center rounded-[10px] bg-[#5b5bd6] text-xs font-semibold text-white" title={brand}>{initials}</span>
        <button type="button" title="Inbox" aria-label="Inbox" onClick={() => choose("")} className={railBtn(!sim && sheet === "")}>
          <Svg size={20}>{I.inbox}</Svg>
          {needs.length > 0 && <span className="absolute -right-1 -top-1 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-[#f08a24] px-1 text-[0.625rem] font-semibold text-white ring-2 ring-[#f7f7f9]">{needs.length}</span>}
        </button>
        <button type="button" title="Try the assistant" aria-label="Try the assistant" onClick={openTest} className={railBtn(sim)}><Svg size={20}>{I.flask}</Svg></button>
        <button type="button" title="Owner studio" aria-label="Owner studio" onClick={() => { window.location.href = "/admin"; }} className={railBtn(false)}><Svg size={20}>{I.studio}</Svg></button>
        <span className="flex-1" />
        <button type="button" title="Notifications" aria-label="Notifications" onClick={() => setSheet("alerts")} className={railBtn(sheet === "alerts")}>
          <Svg size={20}>{I.bell}</Svg>{alertsOff && dot("bg-[#f08a24]")}
        </button>
        <button type="button" title="Who the assistant answers" aria-label="Who the assistant answers" onClick={() => setSheet("mode")} className={railBtn(sheet === "mode")}><Svg size={20}>{I.dial}</Svg></button>
      </nav>

      <div className="grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] lg:grid-cols-[minmax(320px,26%)_minmax(0,1fr)]">
        {/* chats */}
        <section className={`flex min-h-0 min-w-0 flex-col border-[#eceef1] bg-white lg:border-r ${open ? "max-lg:hidden" : ""}`} aria-label="Chats">
          <header className="shrink-0 px-4 pb-2 pt-[calc(0.875rem+env(safe-area-inset-top))] lg:pt-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-[9px] bg-[#5b5bd6] text-[0.6875rem] font-semibold text-white lg:hidden">{initials}</span>
                <h1 className="truncate text-[1.25rem] font-semibold tracking-[-0.01em]">Inbox</h1>
              </div>
              <div className="flex shrink-0 items-center gap-0.5">
                <button type="button" onClick={() => setSheet("mode")} className={`mr-1 inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium ${mode.tone}`} title={mode.label}>
                  <span className="relative flex h-1.5 w-1.5">
                    {data.settings.mode === "on" && <span className="absolute inset-0 animate-ping rounded-full bg-[#30a46c] opacity-60" />}
                    <span className={`relative h-1.5 w-1.5 rounded-full ${mode.dot}`} />
                  </span>
                  {mode.short}
                </button>
                <button type="button" aria-label="Try the assistant" onClick={openTest} className={`${iconBtn} lg:hidden`}><Svg size={20}>{I.flask}</Svg></button>
                <button type="button" aria-label="Notifications" onClick={() => setSheet("alerts")} className={`${iconBtn} lg:hidden`}><Svg size={20}>{I.bell}</Svg>{alertsOff && dot("bg-[#f08a24]")}</button>
                <a href="/admin" aria-label="Owner studio" className={`${iconBtn} lg:hidden`}><Svg size={20}>{I.studio}</Svg></a>
              </div>
            </div>
            <label className="relative mt-3 block">
              <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#9a9ea7]"><Svg size={16} w={2}>{I.search}</Svg></span>
              <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search name, number or message" aria-label="Search chats"
                className="h-9 w-full rounded-[10px] bg-[#f5f6f8] pl-9 pr-3 text-sm outline-none ring-1 ring-transparent transition placeholder:text-[#9a9ea7] focus:bg-white focus:ring-[#c9c9f3]" />
            </label>
            <div className="-mx-1 mt-2.5 flex gap-1.5 overflow-x-auto px-1 pb-1">
              {([["all", "All", 0], ["needs", "Needs you", needs.length], ["unread", "Unread", real.filter((c) => c.unread > 0).length], ["mine", "Yours", real.filter((c) => c.status === "human").length]] as const).map(([k, l, n]) => (
                <button key={k} type="button" onClick={() => setFilter(k)} aria-pressed={filter === k}
                  className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full px-3 text-[0.8125rem] font-medium transition ${filter === k ? "bg-[#16171d] text-white" : k === "needs" && n > 0 ? "bg-[#fff1e3] text-[#9a5410] hover:bg-[#ffe7cf]" : "text-[#4a4e57] hover:bg-[#f1f2f4]"}`}>
                  {l}{n > 0 && k !== "all" && <span className="tabular-nums opacity-80">{n}</span>}
                </button>
              ))}
            </div>
          </header>

          <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))]">
            {list.length === 0 && (
              <li className="grid place-items-center px-6 py-14 text-center">
                <span className="grid h-12 w-12 place-items-center rounded-[14px] bg-[#f1f1fd] text-[#5b5bd6]"><Svg size={22}>{I.inbox}</Svg></span>
                <p className="mt-4 text-base font-semibold">{query ? "No match" : filter === "all" ? "No chats yet" : "All clear"}</p>
                <p className="mt-1 max-w-[17rem] text-sm leading-relaxed text-[#878c96]">{query ? "Try a name, part of a number, or a word from the chat." : filter === "all" ? "When a customer writes to your WhatsApp number, the chat appears here." : filter === "needs" ? "No chat is waiting for you right now." : filter === "unread" ? "You have read everything." : "You have not taken over any chat."}</p>
                {!query && filter === "all" && <button type="button" onClick={openTest} className={`${btn.primary} mt-5`}>Try the assistant</button>}
              </li>
            )}
            {list.map((c) => {
              const on = open === c.id;
              return (
                <li key={c.id}>
                  <button type="button" onClick={() => choose(c.id)} aria-current={on ? "true" : undefined}
                    className={`flex w-full items-center gap-3 rounded-[12px] px-2.5 py-2.5 text-left transition ${on ? "bg-[#f1f1fd]" : "hover:bg-[#f7f7f9]"}`}>
                    <span className="relative">
                      <Avatar c={c} size={42} />
                      {!isSim(c) && c.status === "ai" && botAnswers(c) && <span className="absolute -bottom-0.5 -right-0.5 grid h-[18px] w-[18px] place-items-center rounded-full bg-[#5b5bd6] text-white ring-2 ring-white" title="AI is replying"><Svg size={10} w={2.6}>{I.spark}</Svg></span>}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline justify-between gap-2">
                        <span className={`truncate text-[0.9375rem] ${c.unread ? "font-semibold" : "font-medium"}`}>{title(c)}</span>
                        <span className={`shrink-0 text-[0.6875rem] tabular-nums ${c.unread ? "font-medium text-[#5b5bd6]" : "text-[#9a9ea7]"}`}>{when(c.lastMessageAt)}</span>
                      </span>
                      <span className="mt-0.5 flex items-center justify-between gap-2">
                        <span className={`truncate text-[0.8125rem] ${c.unread ? "text-[#16171d]" : "text-[#878c96]"}`}>{c.lastPreview || (isSim(c) ? "Talk to the assistant as a customer" : "New chat")}</span>
                        <span className="flex shrink-0 items-center gap-1">
                          {c.needsOwner && !isSim(c) && <span className="rounded-full bg-[#fff1e3] px-2 py-px text-[0.625rem] font-semibold text-[#9a5410]">Needs you</span>}
                          {c.state?.orderId && !isSim(c) && <span className="rounded-full bg-[#e9f7ef] px-2 py-px text-[0.625rem] font-semibold text-[#1e7a4c]">Order</span>}
                          {c.status === "human" && !isSim(c) && <span className="rounded-full bg-[#ededfc] px-2 py-px text-[0.625rem] font-semibold text-[#4646c4]">You</span>}
                          {c.unread > 0 && <span className="grid h-[18px] min-w-[18px] place-items-center rounded-full bg-[#5b5bd6] px-1.5 text-[0.6875rem] font-semibold tabular-nums text-white">{c.unread}</span>}
                        </span>
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>

        {/* the chat */}
        <section className={`min-h-0 min-w-0 ${open ? "max-lg:fixed max-lg:inset-0 max-lg:z-50 max-lg:bg-white" : "max-lg:hidden"} ${convo ? "grid grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] xl:grid-cols-[minmax(0,1fr)_320px]" : "flex"}`} aria-label="Conversation">
          {!convo ? (
            <div className="flex flex-1 flex-col items-center justify-center overflow-y-auto bg-[#fafafb] px-8 py-10 text-center">
              <span className="grid h-16 w-16 place-items-center rounded-[18px] bg-white text-[#5b5bd6] ring-1 ring-[#eceef1]"><Svg size={30} w={1.5}>{I.spark}</Svg></span>
              <h2 className="mt-6 text-[1.625rem] font-semibold tracking-[-0.02em]">
                {data.settings.mode === "on" ? "Your assistant is selling" : data.settings.mode === "test" ? "Ready for a trial run" : "Your assistant is resting"}
              </h2>
              <p className="mt-2 max-w-md text-sm leading-relaxed text-[#878c96]">
                {data.settings.mode === "on" ? "It answers every customer in their own language, shows the right pieces, bargains within your limits and takes the order. Pick a chat to read along or step in."
                  : data.settings.mode === "test" ? "It replies only to the numbers you choose. Everyone else's messages wait here for you."
                  : "Messages are saved here and you answer them yourself. Switch the assistant on when you are ready."}
              </p>
              {setupMissing && (
                <p className="mt-4 max-w-md rounded-[12px] bg-[#fff6e0] px-4 py-3 text-left text-sm leading-relaxed text-[#6b4a00]">
                  <span className="font-semibold">Finish connecting WhatsApp. </span>
                  {data.setup.missing.length > 0 && <>Add in Netlify, then redeploy: <span className="font-mono text-xs">{data.setup.missing.join(", ")}</span>. </>}
                  {!data.setup.ai && <>The AI key (ANTHROPIC_API_KEY) is missing, so the assistant cannot reply.</>}
                </p>
              )}
              <div className="mt-7 grid w-full max-w-md grid-cols-3 gap-2.5">
                {stats.map((s) => (
                  <div key={s.l} className={`rounded-[14px] px-3 py-3.5 text-left ring-1 ${s.hot ? "bg-[#fff6ec] ring-[#ffe1c2]" : "bg-white ring-[#eceef1]"}`}>
                    <p className={`text-2xl font-semibold tabular-nums ${s.hot ? "text-[#c2620c]" : ""}`}>{s.n}</p><p className="mt-0.5 text-xs text-[#878c96]">{s.l}</p>
                  </div>
                ))}
              </div>
              <div className="mt-6 flex flex-wrap justify-center gap-2">
                <button type="button" onClick={openTest} disabled={busy} className={btn.primary}><Svg size={17}>{I.flask}</Svg>Try the assistant</button>
                <button type="button" onClick={() => setSheet("mode")} className={btn.quiet}>Choose who it answers</button>
              </div>
              <p className="mt-10 flex items-center gap-1.5 text-xs text-[#9a9ea7]"><Svg size={13} w={2}>{I.lock}</Svg>Your floor prices and notes are never shown to customers</p>
            </div>
          ) : (
            <>
              <div className="flex min-h-0 min-w-0 flex-col bg-white">
                <div className="flex h-[calc(60px+env(safe-area-inset-top))] shrink-0 items-center gap-2 border-b border-[#eceef1] px-2 pt-[env(safe-area-inset-top)] lg:h-[60px] lg:px-4 lg:pt-0">
                  <button type="button" onClick={() => choose("")} aria-label="Back to chats" className={`${iconBtn} shrink-0 lg:hidden`}><Svg w={2}>{I.back}</Svg></button>
                  <button type="button" onClick={() => setShowSide(true)} className="flex min-w-0 flex-1 items-center gap-2.5 text-left xl:pointer-events-none" aria-label="About this chat">
                    <Avatar c={convo} size={36} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[0.9375rem] font-semibold">{title(convo)}</span>
                      <span className="flex items-center gap-1.5 truncate text-xs text-[#878c96]">
                        {typing ? <span className="font-medium text-[#5b5bd6]">AI is typing…</span>
                          : sim ? "Nothing here is sent to WhatsApp"
                          : <>
                              <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${convo.status === "human" ? "bg-[#5b5bd6]" : answering ? "bg-[#30a46c]" : "bg-[#f08a24]"}`} />
                              {convo.status === "human" ? "You are replying" : answering ? "AI is replying" : "Waiting for you"}
                              {convo.language ? ` · ${convo.language}` : ""}
                            </>}
                      </span>
                    </span>
                  </button>
                  {sim ? (
                    <button type="button" disabled={busy} onClick={() => { setPending((l) => l.filter((p) => p.convoId !== open)); act(async () => { const r = await simReset(); return "error" in r ? r : { ok: true as const }; }); }} className={`${btn.quiet} !min-h-8 shrink-0 !rounded-[9px] !px-3 !text-xs`}>Start again</button>
                  ) : (
                    <div className="flex shrink-0 rounded-[10px] bg-[#f1f2f4] p-0.5 text-xs font-medium" role="group" aria-label="Who replies">
                      <button type="button" disabled={busy || convo.status !== "human"} onClick={() => act(() => handBack(convo.id))} aria-pressed={convo.status !== "human"}
                        className={`inline-flex h-7 items-center gap-1 rounded-[8px] px-2.5 transition ${convo.status !== "human" ? "bg-white text-[#4646c4] shadow-[0_1px_2px_rgb(22_23_29/0.08)]" : "text-[#4a4e57] hover:text-[#16171d]"}`}>
                        <Svg size={12} w={2.2}>{I.spark}</Svg>AI
                      </button>
                      <button type="button" disabled={busy || convo.status === "human"} onClick={() => act(() => takeOver(convo.id))} aria-pressed={convo.status === "human"}
                        className={`inline-flex h-7 items-center rounded-[8px] px-2.5 transition ${convo.status === "human" ? "bg-white text-[#16171d] shadow-[0_1px_2px_rgb(22_23_29/0.08)]" : "text-[#4a4e57] hover:text-[#16171d]"}`}>
                        You
                      </button>
                    </div>
                  )}
                  <button type="button" onClick={() => setShowSide(true)} aria-label="About this chat" className={`${iconBtn} shrink-0 xl:hidden`}><Svg>{I.info}</Svg></button>
                </div>

                {convo.needsOwner && !sim && (
                  <div className="shrink-0 px-3 pt-3 sm:px-6"><div className="mx-auto flex max-w-[860px] items-start gap-3 rounded-[12px] bg-[#fff6ec] px-3.5 py-2.5 text-sm text-[#6b3d0b] ring-1 ring-[#ffe1c2]">
                    <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-[#f08a24]" />
                    <p className="min-w-0 flex-1 leading-relaxed"><span className="font-semibold">Needs you:</span> {convo.needsOwner}</p>
                    <button type="button" disabled={busy} onClick={() => done(convo.id)} className="shrink-0 rounded-[8px] bg-white px-2.5 py-1 text-xs font-semibold text-[#9a5410] ring-1 ring-[#ffd7ad] hover:bg-[#fffaf4]">Done</button>
                  </div></div>
                )}

                <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3 sm:px-6">
                  {count === 0 && (
                    <p className="mx-auto mt-10 max-w-xs rounded-[12px] bg-[#f7f7f9] px-4 py-3 text-center text-[0.8125rem] leading-relaxed text-[#4a4e57]">
                      {sim ? "Write as a customer would: “Hi”, “show me a red saree under 8000”, “too expensive”. In any language." : "Loading messages…"}
                    </p>
                  )}
                  <ul className="mx-auto max-w-[860px]">
                    {messages.map((m, i) => {
                      const d = dayLabel(m.createdAt);
                      const sep = d !== lastDay;
                      lastDay = d;
                      const prev = messages[i - 1];
                      const first = sep || !prev || prev.kind === "note" || prev.direction !== m.direction || prev.sender !== m.sender;
                      return (
                        <div key={m.id} className="contents">
                          {sep && <li className="sticky top-0 z-10 flex justify-center py-2"><span className="rounded-full bg-white/90 px-3 py-1 text-[0.6875rem] font-medium text-[#878c96] ring-1 ring-[#eceef1] backdrop-blur">{d}</span></li>}
                          <Bubble m={m} convoId={convo.id} sim={sim} first={first} onButton={tapButton} />
                        </div>
                      );
                    })}
                    {waiting.map((p) => <PendingBubble key={p.id} p={p} onRetry={() => { setPending((l) => l.filter((x) => x.id !== p.id)); if (p.file) sendFile(p.file, LABEL.test(p.body) ? "" : p.body); else { setDraft(p.body); boxRef.current?.focus(); } }} />)}
                    {typing && (
                      <li className="mt-3 flex justify-end">
                        <span className="inline-flex items-center gap-1 rounded-[16px] rounded-br-[6px] bg-[#f3f2ff] px-4 py-3" aria-label="AI is typing">
                          {[0, 1, 2].map((i) => <span key={i} className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#8b8be6]" style={{ animationDelay: `${i * 140}ms` }} />)}
                        </span>
                      </li>
                    )}
                  </ul>
                  <div ref={endRef} />
                </div>

                <div className="shrink-0 px-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-1 sm:px-6">
                  {msg && <p role="alert" className="mx-auto mb-2 max-w-[860px] rounded-[10px] bg-[#fdecec] px-3.5 py-2 text-sm text-[#c4282d]">{msg}</p>}
                  {!sim && !windowOpen ? (
                    <p className="mx-auto max-w-[860px] rounded-[12px] bg-[#f7f7f9] px-4 py-3 text-center text-sm leading-relaxed text-[#878c96]">
                      The customer last wrote more than 24 hours ago. WhatsApp only allows free replies within 24 hours, so wait for them to write again.
                    </p>
                  ) : (
                    <form onSubmit={(e) => { e.preventDefault(); send(); }} className="mx-auto flex max-w-[860px] items-end gap-1.5 rounded-[14px] bg-white p-1.5 ring-1 ring-[#e4e6ea] transition focus-within:ring-[#c9c9f3] focus-within:shadow-[0_0_0_4px_rgb(91_91_214/0.08)]">
                      {!sim && (
                        <>
                          <button type="button" onClick={() => fileRef.current?.click()} aria-label="Send a photo, video or file" title="Photo, video or file" className="grid h-9 w-9 shrink-0 place-items-center rounded-[10px] text-[#878c96] hover:bg-[#f1f2f4] hover:text-[#16171d]"><Svg size={20} w={1.8}>{I.clip}</Svg></button>
                          <input ref={fileRef} type="file" accept="image/*,video/*,application/pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.zip" hidden onChange={(e) => { sendFile(e.target.files?.[0]); e.target.value = ""; }} />
                        </>
                      )}
                      {sim && (
                        <>
                          <button type="button" onClick={() => fileRef.current?.click()} aria-label="Send a photo as the customer" className="grid h-9 w-9 shrink-0 place-items-center rounded-[10px] text-[#878c96] hover:bg-[#f1f2f4] hover:text-[#16171d]"><Svg size={20} w={1.9}>{I.plus}</Svg></button>
                          <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => { attach(e.target.files?.[0]); e.target.value = ""; }} />
                        </>
                      )}
                      <textarea ref={boxRef} value={draft} rows={1} maxLength={4000} aria-label="Message"
                        onChange={(e) => { setDraft(e.target.value); e.target.style.height = ""; e.target.style.height = `${Math.min(e.target.scrollHeight, 140)}px`; }}
                        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }}
                        placeholder={sim ? "Type as a customer" : "Write a reply"} title={!sim && convo.status === "ai" ? "Sending a reply switches this chat to You" : undefined}
                        className="max-h-[140px] min-h-9 flex-1 resize-none bg-transparent px-2 py-[7px] text-[0.9375rem] leading-normal outline-none placeholder:text-[#9a9ea7]" />
                      <button type="submit" disabled={!draft.trim()} aria-label="Send" className="grid h-9 w-9 shrink-0 place-items-center rounded-[10px] bg-[#5b5bd6] text-white transition hover:bg-[#4c4cc4] active:scale-95 disabled:bg-[#e4e6ea] disabled:text-[#9a9ea7]">
                        <Svg size={18} w={2.2}>{I.up}</Svg>
                      </button>
                    </form>
                  )}
                </div>
              </div>

              <aside className="hidden min-h-0 border-l border-[#eceef1] xl:block" aria-label="About this chat"><SidePanel convo={convo} side={data.side} answers={answering} /></aside>
              {showSide && (
                <div className="fixed inset-0 z-[60] flex justify-end bg-[#16171d]/25 xl:hidden" onClick={() => setShowSide(false)}>
                  <div className="h-full w-full max-w-[360px] bg-[#fafafb] pt-[env(safe-area-inset-top)] shadow-[-12px_0_40px_rgb(22_23_29/0.12)]" onClick={(e) => e.stopPropagation()}><SidePanel convo={convo} side={data.side} answers={answering} onClose={() => setShowSide(false)} /></div>
                </div>
              )}
            </>
          )}
        </section>
      </div>

      {/* new-message cards */}
      <div className="pointer-events-none fixed inset-x-3 top-[calc(0.75rem+env(safe-area-inset-top))] z-[80] flex flex-col items-end gap-2 sm:left-auto sm:right-5 sm:w-[360px]" aria-live="polite">
        {toasts.map((t) => (
          <button key={t.id} type="button" onClick={() => { setToasts((x) => x.filter((y) => y.id !== t.id)); choose(t.convoId); }}
            className="pop-in pointer-events-auto flex w-full items-start gap-3 rounded-[14px] bg-white p-3 text-left text-[#16171d] shadow-[0_12px_40px_rgb(22_23_29/0.16)] ring-1 ring-[#eceef1]">
            <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-[10px] ${t.urgent ? "bg-[#fff1e3] text-[#c2620c]" : "bg-[#f1f1fd] text-[#5b5bd6]"}`}><Svg size={18}>{t.urgent ? I.bell : I.chats}</Svg></span>
            <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{t.title}</span><span className="line-clamp-2 text-[0.8125rem] leading-snug text-[#878c96]">{t.body}</span></span>
          </button>
        ))}
      </div>

      {sheet === "mode" && <BotSettings settings={data.settings} onClose={() => setSheet("")} onSaved={(s) => setData((d) => ({ ...d, settings: s }))} />}
      {sheet === "alerts" && <AlertsSheet a={alerts} onClose={() => setSheet("")} />}
    </div>
  );
}
