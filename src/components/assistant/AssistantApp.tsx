"use client";
// The sales assistant, in its own full-screen window: every WhatsApp chat, what the AI said,
// what it showed and offered, and one tap to step in. Installs on a phone like an app.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { clearNeed, handBack, markRead, ownerReply, saveBot, simReset, simSend, takeOver, translateMessage } from "@/app/admin/inbox-actions";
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
type Pending = { id: string; convoId: string; body: string; image: string; side: "in" | "out"; at: number; failed: string };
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

const btn = {
  primary: "inline-flex min-h-10 items-center justify-center gap-2 rounded-full bg-[#008069] px-4 text-sm font-semibold text-white transition hover:bg-[#017561] active:scale-[0.98] disabled:opacity-50",
  quiet: "inline-flex min-h-10 items-center justify-center gap-2 rounded-full border border-line bg-white px-4 text-sm font-semibold text-ink transition hover:border-[#00a884] hover:text-[#008069] active:scale-[0.98] disabled:opacity-50",
  gold: "inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-marigold px-5 text-sm font-semibold text-ink transition hover:bg-[#f0b356] active:scale-[0.98] disabled:opacity-50",
};

const Svg = ({ children, size = 20, w = 1.7 }: { children: React.ReactNode; size?: number; w?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={w} strokeLinecap="round" strokeLinejoin="round" aria-hidden>{children}</svg>
);
const I = {
  chats: <path d="M20 12a8 8 0 0 1-11.8 7L4 20l1.1-4A8 8 0 1 1 20 12z" />,
  spark: <><path d="M12 3.5l1.7 4.8 4.8 1.7-4.8 1.7L12 16.5l-1.7-4.8L5.5 10l4.8-1.7z" /><path d="M18.5 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z" /></>,
  bell: <><path d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2.5h-15z" /><path d="M10 21h4" /></>,
  dial: <><circle cx="12" cy="12" r="3" /><path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M5.6 18.4l1.8-1.8M16.6 7.4l1.8-1.8" /></>,
  studio: <><rect x="4" y="4" width="7" height="7" rx="1.6" /><rect x="13" y="4" width="7" height="7" rx="1.6" /><rect x="4" y="13" width="7" height="7" rx="1.6" /><rect x="13" y="13" width="7" height="7" rx="1.6" /></>,
  back: <path d="M15 5l-7 7 7 7" />,
  info: <><circle cx="12" cy="12" r="8.5" /><path d="M12 11v5M12 7.8v.2" /></>,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="M20 20l-4.2-4.2" /></>,
  photo: <><rect x="3" y="5" width="18" height="14" rx="2.5" /><circle cx="9" cy="10.5" r="1.6" /><path d="M21 16l-5-5-8 8" /></>,
  close: <path d="M6 6l12 12M18 6L6 18" />,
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

function Ticks({ status }: { status: string }) {
  if (status === "failed") return <span className="font-semibold text-[#ea0038]">Not sent</span>;
  if (status === "sending") return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-label="Sending"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" strokeLinecap="round" /></svg>;
  if (!status) return null;
  const two = status === "delivered" || status === "read";
  return (
    <svg width="16" height="11" viewBox="0 0 16 11" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"
      className={status === "read" ? "text-[#53bdeb]" : ""} aria-label={status}>
      <path d="M1 6l3 3 6-7" />{two && <path d="M7 9l1 0 6-7" />}
    </svg>
  );
}

const modeText: Record<BotMode, { label: string; short: string; tone: string; dot: string }> = {
  off: { label: "Assistant is off", short: "Off", tone: "bg-[#f0f2f5] text-[#54656f]", dot: "bg-[#8696a0]" },
  test: { label: "Test numbers only", short: "Testing", tone: "bg-[#fff6d9] text-[#7a5b00]", dot: "bg-[#f0b330]" },
  on: { label: "Assistant is live", short: "Live", tone: "bg-[#e7fce3] text-[#008069]", dot: "bg-[#25d366]" },
};

function Avatar({ c, size = 44 }: { c: Conversation; size?: number }) {
  const letter = isSim(c) ? "T" : (c.name.trim()[0] || "#").toUpperCase();
  const hue = [...c.phone].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) % 360, 7);
  return (
    <span className="grid shrink-0 place-items-center rounded-full font-medium text-white" aria-hidden
      style={{ width: size, height: size, fontSize: size * 0.42, background: isSim(c) ? "#e9a23b" : `hsl(${hue} 32% 52%)` }}>{letter}</span>
  );
}

// WhatsApp's look: chat wallpaper, bubble colours and the little tail on the first bubble of a run.
const WALL = `url("data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns='http://www.w3.org/2000/svg' width='200' height='200' viewBox='0 0 200 200' fill='none' stroke='#cfc6b8' stroke-width='1.3' stroke-linecap='round' stroke-linejoin='round' opacity='0.55'>
  <circle cx='24' cy='24' r='7'/><path d='M24 11v-3M24 40v-3M11 24h-3M40 24h-3M15 15l-2-2M35 35l-2-2M15 33l-2 2M35 13l-2 2'/>
  <path d='M80 14l22 10-22 10 5-10z'/>
  <rect x='140' y='14' width='26' height='18' rx='4'/><circle cx='153' cy='23' r='5'/>
  <path d='M20 86c0-8 6-14 6-14s6 6 6 14a6 6 0 0 1-12 0z'/>
  <path d='M70 72h26a6 6 0 0 1 6 6v10a6 6 0 0 1-6 6H82l-8 6v-6h-4a6 6 0 0 1-6-6V78a6 6 0 0 1 6-6z'/>
  <path d='M146 96c-10-6-14-12-10-18 3-4 8-3 10 1 2-4 7-5 10-1 4 6 0 12-10 18z'/>
  <path d='M18 150l6-12 6 12zM40 160l-8 0M14 160h-4'/>
  <path d='M80 136v20M80 136l14-4v18'/><circle cx='76' cy='156' r='4'/><circle cx='90' cy='150' r='4'/>
  <path d='M140 140c10-14 26-14 30 0-10 8-22 8-30 0zM140 140l30 0'/>
  <path d='M100 190l4-8 8-1-6-6 2-8-8 4-7-4 1 8-6 6 8 1z'/>
  <rect x='10' y='182' width='22' height='14' rx='2'/><path d='M10 184l11 7 11-7'/>
  </svg>`,
)}")`;
const TailIn = () => <svg viewBox="0 0 8 13" width="8" height="13" className="absolute -left-2 top-0 text-white" aria-hidden><path fill="currentColor" d="M1.53 3.57 8 12.19V0H2.81C1.03 0 .26 2.15 1.53 3.57z" /></svg>;
const TailOut = () => <svg viewBox="0 0 8 13" width="8" height="13" className="absolute -right-2 top-0 text-[#d9fdd3]" aria-hidden><path fill="currentColor" d="M6.47 3.57 0 12.19V0h5.19c1.78 0 2.55 2.15 1.28 3.57z" /></svg>;
const bubbleShadow = "shadow-[0_1px_0.5px_rgb(11_20_26/0.13)]";

/** Time and ticks sit inside the bubble, bottom right, like WhatsApp; a spacer keeps text from running under them. */
function Stamp({ at, status, over }: { at: string | number; status?: string; over?: boolean }) {
  return (
    <span className={`absolute bottom-[5px] right-2 flex items-center gap-[3px] text-[0.6875rem] leading-none ${over ? "rounded-full bg-black/35 px-1.5 py-1 text-white" : "text-[#667781]"}`}>
      {clock(at)}{status !== undefined && <Ticks status={status} />}
    </span>
  );
}

// ---------- one message ----------
function Bubble({ m, convoId, sim, first, onButton }: { m: ChatMessage; convoId: string; sim: boolean; first: boolean; onButton: (id: string, title: string) => void }) {
  const [en, setEn] = useState<string | null>(typeof m.meta.en === "string" ? m.meta.en : null);
  const [busy, setBusy] = useState(false);
  if (m.kind === "note") {
    return <li className="my-2 flex justify-center px-4"><span className={`max-w-[88%] rounded-[7.5px] bg-[#ffeecd] px-3 py-1.5 text-center text-[0.8125rem] leading-snug text-[#54656f] ${bubbleShadow}`}>{m.body}</span></li>;
  }
  const mine = m.direction === "out";
  const owner = m.sender === "owner";
  const image = m.kind === "image" || m.kind === "card"
    ? (typeof m.meta.image === "string" ? m.meta.image : typeof m.meta.dataUrl === "string" ? m.meta.dataUrl : typeof m.meta.mediaId === "string" ? `/api/admin/wa-media/${m.meta.mediaId}` : "")
    : "";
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
  return (
    <li className={`flex ${mine ? "justify-end" : "justify-start"} ${first ? "mt-2.5" : "mt-0.5"}`}>
      <div className={`max-w-[85%] sm:max-w-[65%] ${m.kind === "card" ? "w-[300px]" : ""}`}>
        <div className={`relative rounded-[7.5px] ${first ? (mine ? "rounded-tr-none" : "rounded-tl-none") : ""} ${mine ? "bg-[#d9fdd3]" : "bg-white"} p-[3px] text-[#111b21] ${bubbleShadow}`}>
          {first && (mine ? <TailOut /> : <TailIn />)}
          {mine && first && (
            <p className={`flex items-center gap-1 px-1.5 pt-0.5 text-[0.75rem] font-semibold ${owner ? "text-[#1f6fb2]" : "text-[#008069]"}`}>
              {owner ? "You" : <><Svg size={11} w={2.2}>{I.spark}</Svg>Assistant</>}
            </p>
          )}
          {m.meta.replyTo !== undefined && !m.meta.buttonId && !mine && <p className="mx-0.5 mb-0.5 rounded-[5px] border-l-4 border-[#06cf9c] bg-black/[0.04] px-2 py-1 text-[0.75rem] text-[#667781]">Replying to an earlier message</p>}
          {image && (
            <div className="relative">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={image} alt={m.kind === "card" ? "Product photo" : "Photo"} loading="lazy" className="block max-h-[340px] w-full rounded-[6px] bg-[#f0f2f5] object-contain" />
              {!m.body && m.kind !== "card" && <Stamp at={m.createdAt} status={status} over />}
            </div>
          )}
          {typeof m.meta.buttonId === "string" && !mine && (
            <p className="mx-0.5 mb-0.5 rounded-[5px] border-l-4 border-[#06cf9c] bg-black/[0.04] px-2 py-1 text-[0.75rem] text-[#667781]">Tapped on the card for code {m.meta.buttonId.split(":")[1] ?? ""}</p>
          )}
          {(m.body || m.kind === "card") && (
            <div className="relative whitespace-pre-wrap break-words px-1.5 pb-1 pt-1 text-[0.9375rem] leading-[1.38]">
              <Rich text={m.body} />
              {typeof m.meta.footer === "string" && <span className="mt-1 block text-[0.8125rem] text-[#667781]">{m.meta.footer}</span>}
              <span className={`inline-block h-3 align-baseline ${status !== undefined ? "w-[74px]" : "w-[52px]"}`} aria-hidden />
              <Stamp at={m.createdAt} status={status} />
            </div>
          )}
          {m.kind === "card" && buttons.length > 0 && (
            <div className="-mx-[3px] -mb-[3px] mt-[3px] divide-y divide-[#e9edef] border-t border-[#e9edef]">
              {buttons.map((b, i) => {
                const inner = <><svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden><path d="M10 9V5l-7 7 7 7v-4.1c5 0 8.5 1.6 11 5.1-1-5-4-10-11-11z" /></svg>{b}</>;
                return sim
                  ? <button key={b} type="button" onClick={() => onButton(`${i === 0 ? "buy" : "photos"}:${code}`, b)} className="flex min-h-[42px] w-full items-center justify-center gap-1.5 text-[0.9375rem] text-[#027eb5] hover:bg-black/[0.03]">{inner}</button>
                  : <span key={b} className="flex min-h-[42px] items-center justify-center gap-1.5 text-[0.9375rem] text-[#027eb5]">{inner}</span>;
              })}
            </div>
          )}
        </div>
        {en && <p className={`mt-1 rounded-[7.5px] bg-white/90 px-2.5 py-1.5 text-[0.8125rem] leading-relaxed text-[#54656f] ${bubbleShadow}`}><span className="font-semibold text-[#111b21]">English:</span> {en}</p>}
        {((m.status === "failed" && typeof m.meta.error === "string") || (foreign && !en)) && (
          <p className={`mt-0.5 flex items-center gap-1.5 px-1 text-[0.6875rem] text-[#667781] ${mine ? "justify-end" : ""}`}>
            {m.status === "failed" && typeof m.meta.error === "string" && <span className="max-w-[18rem] truncate text-[#ea0038]" title={m.meta.error}>{m.meta.error}</span>}
            {foreign && !en && <button type="button" onClick={toEnglish} disabled={busy} className="font-medium text-[#008069] hover:underline">{busy ? "Translating…" : "Translate"}</button>}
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
    <li className={`mt-0.5 flex ${mine ? "justify-end" : "justify-start"}`}>
      <div className="max-w-[85%] sm:max-w-[65%]">
        <div className={`relative rounded-[7.5px] ${mine ? "bg-[#d9fdd3]" : "bg-white"} p-[3px] text-[#111b21] ${p.failed ? "opacity-70" : ""} ${bubbleShadow}`}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {p.image && <img src={p.image} alt="Photo" className="block max-h-[340px] w-full rounded-[6px] bg-[#f0f2f5] object-contain" />}
          <div className="relative whitespace-pre-wrap break-words px-1.5 pb-1 pt-1 text-[0.9375rem] leading-[1.38]">
            {p.body}<span className="inline-block h-3 w-[74px]" aria-hidden />
            <Stamp at={p.at} status={p.failed ? "" : "sending"} />
          </div>
        </div>
        {p.failed && (
          <p className={`mt-0.5 flex items-center gap-1.5 px-1 text-[0.6875rem] ${mine ? "justify-end" : ""}`}>
            <span className="font-semibold text-[#ea0038]">{p.failed}</span>
            <button type="button" onClick={onRetry} className="font-semibold text-[#008069] hover:underline">Edit and resend</button>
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
    <div className="fixed inset-0 z-[70] grid place-items-end bg-deep/55 backdrop-blur-[2px] sm:place-items-center" role="dialog" aria-modal="true" aria-label="Assistant settings" onClick={onClose}>
      <div className="pop-in max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-[28px] bg-white p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] shadow-2xl sm:rounded-[28px] sm:p-7" onClick={(e) => e.stopPropagation()}>
        <h2 className="display text-[1.7rem]">Who the assistant answers</h2>
        <p className="mt-1 text-sm text-muted">Every message is always saved here, whichever you choose.</p>
        <div className="mt-4 grid gap-2">
          {options.map((o) => (
            <label key={o.v} className={`flex cursor-pointer gap-3 rounded-2xl border p-3.5 transition ${mode === o.v ? "border-peacock bg-tint/50" : "border-line hover:border-peacock/50"}`}>
              <input type="radio" name="mode" checked={mode === o.v} onChange={() => { setMode(o.v); setErr(""); }} className="mt-1 h-4 w-4 accent-[#0f4443]" />
              <span><span className="block text-sm font-semibold">{o.t}</span><span className="block text-xs leading-relaxed text-muted">{o.d}</span></span>
            </label>
          ))}
        </div>
        {mode === "test" && (
          <label className="mt-4 block">
            <span className="field-label">Test numbers, one per line</span>
            <textarea value={nums} onChange={(e) => setNums(e.target.value)} rows={3} className="field font-mono text-sm" placeholder={"+91 98765 43210"} />
            <span className="mt-1 block text-xs leading-relaxed text-muted">Use the WhatsApp number with country code. Add your own, save, then message the store number from that phone.</span>
          </label>
        )}
        {mode === "on" && settings.mode !== "on" && (
          <p className="mt-4 rounded-2xl bg-marigold/15 px-3.5 py-2.5 text-sm text-amber">From the moment you save, the assistant will reply to every customer who writes in.</p>
        )}
        {err && <p role="alert" className="mt-3 text-sm font-medium text-rose">{err}</p>}
        <div className="mt-5 flex gap-2">
          <button type="button" onClick={save} disabled={busy} className={`${btn.primary} !min-h-11 flex-1`}>{busy ? "Saving…" : "Save"}</button>
          <button type="button" onClick={onClose} disabled={busy} className={`${btn.quiet} !min-h-11 flex-1`}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

// ---------- beside the chat: who this is, what they were shown, the order ----------
function SidePanel({ convo, side, answers, onClose }: { convo: Conversation; side: Side; answers: boolean; onClose?: () => void }) {
  const sim = isSim(convo);
  const left = convo.lastInboundAt ? DAY - (Date.now() - new Date(convo.lastInboundAt).getTime()) : 0;
  const hours = Math.max(0, Math.floor(left / 3600000)), mins = Math.max(0, Math.floor((left % 3600000) / 60000));
  return (
    <div className="flex h-full min-h-0 flex-col bg-[#f0f2f5]">
      <div className="flex items-center justify-between px-5 pt-5">
        <p className="text-sm font-semibold text-muted">About this chat</p>
        {onClose && <button type="button" onClick={onClose} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-full text-muted hover:bg-mist"><Svg size={18} w={2}>{I.close}</Svg></button>}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6">
        <div className="mt-4 flex flex-col items-center text-center">
          <Avatar c={convo} size={72} />
          <p className="display mt-3 text-[1.45rem]">{title(convo)}</p>
          {sim ? <p className="mt-0.5 text-sm text-muted">You, pretending to be a customer</p>
            : <a href={`https://wa.me/${convo.phone}`} target="_blank" rel="noopener noreferrer" className="mt-0.5 text-sm font-medium text-[#008069] underline underline-offset-4">{prettyPhone(convo.phone)}</a>}
          <div className="mt-3 flex flex-wrap justify-center gap-1.5">
            <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${convo.status === "human" ? "bg-[#008069] text-white" : "bg-[#e3f1e8] text-[#17613a]"}`}>{convo.status === "human" ? "You are replying" : answers ? "Assistant is replying" : "Waiting for you"}</span>
            {convo.language && <span className="rounded-full bg-white px-2.5 py-1 text-xs font-semibold text-muted ring-1 ring-line">{convo.language}</span>}
          </div>
        </div>

        {!sim && (
          <section className="mt-6 rounded-2xl bg-white p-4 ring-1 ring-line/80">
            <p className="text-sm font-semibold">Free reply window</p>
            {left > 0 ? (
              <>
                <p className="mt-0.5 text-xs leading-relaxed text-muted">You can reply for another {hours ? `${hours}h ` : ""}{mins}m. WhatsApp resets this each time the customer writes.</p>
                <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-mist"><div className="h-full rounded-full bg-[#008069]" style={{ width: `${Math.min(100, (left / DAY) * 100)}%` }} /></div>
              </>
            ) : <p className="mt-0.5 text-xs leading-relaxed text-muted">Closed. The customer last wrote more than 24 hours ago, so a free reply is not allowed until they write again.</p>}
          </section>
        )}

        {side?.order && (
          <section className="mt-3 rounded-lg bg-[#008069] p-4 text-white">
            <p className="text-xs font-semibold text-[#d9fdd3]">Order from this chat</p>
            <p className="display mt-1 text-2xl">{inr(side.order.total)}</p>
            <p className="mt-0.5 text-xs text-cream/70">{side.order.id} · {side.order.items} {side.order.items === 1 ? "piece" : "pieces"} · {side.order.paid ? "Paid" : "Waiting for payment"}</p>
            <a href="/admin/orders" className="mt-3 inline-flex min-h-9 items-center rounded-full bg-cream/10 px-3.5 text-xs font-semibold text-cream hover:bg-cream/20">Open orders</a>
          </section>
        )}

        <section className="mt-5">
          <p className="text-sm font-semibold">Pieces shown{side?.pieces.length ? ` · ${side.pieces.length}` : ""}</p>
          {!side?.pieces.length ? <p className="mt-1 text-xs leading-relaxed text-muted">Nothing yet. Pieces the assistant shows this customer, and any special price it offers, appear here.</p> : (
            <ul className="mt-2.5 space-y-2">
              {side.pieces.map((p) => (
                <li key={p.code} className="flex gap-3 rounded-2xl bg-white p-2 ring-1 ring-line/80">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {p.image ? <img src={p.image} alt="" loading="lazy" className="h-[72px] w-14 shrink-0 rounded-xl bg-tint object-contain" /> : <span className="h-[72px] w-14 shrink-0 rounded-xl bg-tint" />}
                  <div className="min-w-0 flex-1 py-0.5">
                    <p className="truncate text-sm font-semibold">{p.name}</p>
                    <p className="text-xs text-muted">{p.code} · {p.stock > 0 ? (p.stock === 1 ? "1 left" : `${p.stock} in stock`) : "Sold out"}</p>
                    <p className="mt-1 flex flex-wrap items-center gap-1.5 text-sm">
                      <span className={p.offer && p.offer < p.price ? "text-muted line-through" : "font-semibold"}>{inr(p.price)}</span>
                      {p.offer > 0 && p.offer < p.price && <span className="rounded-full bg-marigold/25 px-2 py-0.5 text-xs font-semibold text-amber">Offered {inr(p.offer)}</span>}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        {Boolean(side?.flags.length) && (
          <section className="mt-5">
            <p className="text-sm font-semibold">{convo.needsOwner ? "The assistant asked you" : "Earlier requests (dealt with)"}</p>
            <ul className="mt-2 space-y-1.5">
              {side!.flags.map((f, i) => <li key={i} className="rounded-xl bg-marigold/12 px-3 py-2 text-xs leading-relaxed text-amber ring-1 ring-marigold/25">{f}</li>)}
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

  // New messages appear on their own. Ask every second while a reply is on its way, every three otherwise.
  useEffect(() => {
    let stop = false, timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      if (document.visibilityState === "visible") await load();
      if (!stop) timer = setTimeout(tick, fastRef.current ? 1000 : 3000);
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
    const r = await fn().catch((e: unknown) => ({ error: staleApp(e) ? "The app was just updated. Reloading…" : "Not sent. Check the internet." }));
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

  const railBtn = (on: boolean) => `relative grid h-10 w-10 place-items-center rounded-full transition ${on ? "bg-[#d9dbdf] text-[#111b21]" : "text-[#54656f] hover:bg-[#e9edef]"}`;
  const iconBtn = "relative grid h-10 w-10 place-items-center rounded-full transition hover:bg-black/[0.06]";
  let lastDay = "";
  return (
    <div className="flex h-dvh overflow-hidden bg-[#eae6df] text-[#111b21] lg:bg-[linear-gradient(#00a884_0,#00a884_127px,#eae6df_127px)]">
      <div className="mx-auto flex min-w-0 max-w-[1700px] flex-1 overflow-hidden bg-white lg:my-[19px] lg:mx-[19px] lg:shadow-[0_6px_18px_rgb(11_20_26/0.05)]">
        {/* rail: computer only, like WhatsApp Web */}
        <nav aria-label="Sales assistant" className="hidden w-16 shrink-0 flex-col items-center gap-2 border-r border-[#e9edef] bg-[#f0f2f5] py-3 lg:flex">
          <button type="button" title="Chats" aria-label="Chats" onClick={() => choose("")} className={railBtn(!sim)}>
            <Svg size={22}>{I.chats}</Svg>
            {needs.length > 0 && <span className="absolute -right-0.5 -top-0.5 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-[#25d366] px-1 text-[0.625rem] font-bold text-white">{needs.length}</span>}
          </button>
          <button type="button" title="Try the assistant" aria-label="Try the assistant" onClick={openTest} className={railBtn(sim)}><Svg size={22}>{I.spark}</Svg></button>
          <button type="button" title="Notifications" aria-label="Notifications" onClick={() => setSheet("alerts")} className={railBtn(sheet === "alerts")}>
            <Svg size={22}>{I.bell}</Svg>
            {alertsOff && <span className="absolute right-2 top-2 h-2 w-2 rounded-full bg-[#25d366]" />}
          </button>
          <button type="button" title="Who the assistant answers" aria-label="Who the assistant answers" onClick={() => setSheet("mode")} className={railBtn(sheet === "mode")}><Svg size={22}>{I.dial}</Svg></button>
          <a href="/admin" title="Owner studio" aria-label="Owner studio" className={`${railBtn(false)} mt-auto`}><Svg size={22}>{I.studio}</Svg></a>
          <span className="mt-1 grid h-10 w-10 place-items-center rounded-full bg-[#008069] text-sm font-semibold text-white" title={brand}>{a[0]}</span>
        </nav>

        <div className="grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] lg:grid-cols-[minmax(340px,30%)_minmax(0,1fr)]">
          {/* chats */}
          <section className={`flex min-h-0 min-w-0 flex-col border-[#e9edef] bg-white lg:border-r ${open ? "max-lg:hidden" : ""}`} aria-label="Chats">
            {/* phone: green bar like the WhatsApp app */}
            <header className="bg-[#008069] px-4 pb-3 pt-[calc(0.75rem+env(safe-area-inset-top))] text-white lg:hidden">
              <div className="flex items-center justify-between gap-2">
                <p className="truncate text-[1.375rem] font-semibold">{brand}</p>
                <div className="flex shrink-0 items-center">
                  <button type="button" aria-label="Try the assistant" onClick={openTest} className={iconBtn}><Svg size={22}>{I.spark}</Svg></button>
                  <button type="button" aria-label="Notifications" onClick={() => setSheet("alerts")} className={iconBtn}>
                    <Svg size={22}>{I.bell}</Svg>{alertsOff && <span className="absolute right-2 top-2 h-2 w-2 rounded-full bg-[#f0b330]" />}
                  </button>
                  <a href="/admin" aria-label="Owner studio" className={iconBtn}><Svg size={22}>{I.studio}</Svg></a>
                </div>
              </div>
            </header>
            {/* computer: WhatsApp Web panel header */}
            <header className="hidden h-[59px] shrink-0 items-center justify-between bg-[#f0f2f5] px-4 lg:flex">
              <p className="truncate text-[1.375rem] font-bold text-[#111b21]">Chats</p>
              <p className="truncate text-sm text-[#667781]">{brand}</p>
            </header>

            <div className="border-b border-[#e9edef] px-3 pb-2 pt-2">
              <button type="button" onClick={() => setSheet("mode")} className={`flex min-h-9 w-full items-center gap-2.5 rounded-lg px-3 text-left text-[0.8125rem] font-medium ${mode.tone}`}>
                <span className="relative flex h-2 w-2">
                  {data.settings.mode === "on" && <span className="absolute inset-0 animate-ping rounded-full bg-[#25d366] opacity-60" />}
                  <span className={`relative h-2 w-2 rounded-full ${mode.dot}`} />
                </span>
                <span className="flex-1 truncate">{mode.label}</span>
                <span className="shrink-0 text-xs opacity-75">Change</span>
              </button>
              <label className="relative mt-2 block">
                <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[#54656f]"><Svg size={16} w={2}>{I.search}</Svg></span>
                <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search or start a new chat" aria-label="Search chats"
                  className="h-9 w-full rounded-lg bg-[#f0f2f5] pl-11 pr-3 text-[0.9375rem] outline-none placeholder:text-[#667781] focus:bg-white focus:ring-2 focus:ring-[#00a884]" />
              </label>
              <div className="mt-2 flex gap-2 overflow-x-auto">
                {([["all", "All", 0], ["unread", "Unread", real.filter((c) => c.unread > 0).length], ["needs", "Needs you", needs.length], ["mine", "Yours", real.filter((c) => c.status === "human").length]] as const).map(([k, l, n]) => (
                  <button key={k} type="button" onClick={() => setFilter(k)} aria-pressed={filter === k}
                    className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-[0.875rem] transition ${filter === k ? "bg-[#e7fce3] font-medium text-[#008069]" : "bg-[#f0f2f5] text-[#54656f] hover:bg-[#e9edef]"}`}>
                    {l}{n > 0 && k !== "all" && <span className="text-xs opacity-80">{n}</span>}
                  </button>
                ))}
              </div>
            </div>

            <ul className="min-h-0 flex-1 overflow-y-auto pb-[calc(0.5rem+env(safe-area-inset-bottom))]">
              {list.length === 0 && (
                <li className="grid place-items-center px-6 py-14 text-center">
                  <span className="grid h-14 w-14 place-items-center rounded-full bg-[#f0f2f5] text-[#008069]"><Svg size={24}>{I.chats}</Svg></span>
                  <p className="mt-4 text-lg font-semibold">{query ? "No match" : filter === "all" ? "No chats yet" : "Nothing here"}</p>
                  <p className="mt-1 max-w-[17rem] text-sm leading-relaxed text-[#667781]">{query ? "Try a name, part of a number, or a word from the chat." : filter === "all" ? "When a customer writes to your WhatsApp number, the chat appears here." : filter === "needs" ? "No chat is waiting for you right now." : filter === "unread" ? "You have read everything." : "You have not taken over any chat."}</p>
                  {!query && filter === "all" && <button type="button" onClick={openTest} className="mt-5 inline-flex min-h-10 items-center rounded-full bg-[#008069] px-5 text-sm font-medium text-white">Try the assistant</button>}
                </li>
              )}
              {list.map((c) => (
                <li key={c.id}>
                  <button type="button" onClick={() => choose(c.id)} aria-current={open === c.id ? "true" : undefined}
                    className={`group flex w-full items-center gap-3 pl-3 text-left transition ${open === c.id ? "bg-[#f0f2f5]" : "hover:bg-[#f5f6f6]"}`}>
                    <span className="relative py-2.5">
                      <Avatar c={c} size={49} />
                      {!isSim(c) && c.status === "ai" && botAnswers(c) && <span className="absolute bottom-2 -right-0.5 grid h-[18px] w-[18px] place-items-center rounded-full bg-[#00a884] text-white ring-2 ring-white" title="Assistant is replying"><Svg size={10} w={2.6}>{I.spark}</Svg></span>}
                    </span>
                    <span className="min-w-0 flex-1 border-b border-[#e9edef] py-3 pr-3.5 group-last:border-transparent">
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="truncate text-[1.0625rem] text-[#111b21]">{title(c)}</span>
                        <span className={`shrink-0 text-xs ${c.unread ? "font-medium text-[#1fa855]" : "text-[#667781]"}`}>{when(c.lastMessageAt)}</span>
                      </span>
                      <span className="mt-0.5 flex items-center justify-between gap-2">
                        <span className={`truncate text-sm ${c.unread ? "text-[#111b21]" : "text-[#667781]"}`}>{c.lastPreview || (isSim(c) ? "Talk to the assistant as a customer" : "New chat")}</span>
                        <span className="flex shrink-0 items-center gap-1.5">
                          {c.needsOwner && !isSim(c) && <span className="rounded-full bg-[#fff6d9] px-2 py-px text-[0.6875rem] font-semibold text-[#7a5b00]">Needs you</span>}
                          {c.state?.orderId && !isSim(c) && <span className="rounded-full bg-[#e7fce3] px-2 py-px text-[0.6875rem] font-semibold text-[#008069]">Order</span>}
                          {c.status === "human" && !isSim(c) && <span className="rounded-full bg-[#e8f1fb] px-2 py-px text-[0.6875rem] font-semibold text-[#1f6fb2]">You</span>}
                          {c.unread > 0 && <span className="grid h-5 min-w-5 place-items-center rounded-full bg-[#25d366] px-1.5 text-[0.75rem] font-semibold text-white">{c.unread}</span>}
                        </span>
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>

          {/* the chat */}
          <section className={`min-h-0 min-w-0 ${open ? "max-lg:fixed max-lg:inset-0 max-lg:z-50 max-lg:bg-[#efeae2]" : "max-lg:hidden"} ${convo ? "grid grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] xl:grid-cols-[minmax(0,1fr)_340px]" : "flex"}`} aria-label="Conversation">
            {!convo ? (
              <div className="relative flex flex-1 flex-col items-center justify-center overflow-y-auto border-b-[6px] border-[#25d366] bg-[#f0f2f5] px-8 py-10 text-center">
                <span className="grid h-24 w-24 place-items-center rounded-full bg-white text-[#00a884] shadow-sm"><Svg size={44} w={1.4}>{I.spark}</Svg></span>
                <h2 className="mt-7 text-[2rem] font-light text-[#41525d]">
                  {data.settings.mode === "on" ? "Your assistant is selling" : data.settings.mode === "test" ? "Ready for a trial run" : "Your assistant is resting"}
                </h2>
                <p className="mt-3 max-w-lg text-sm leading-relaxed text-[#667781]">
                  {data.settings.mode === "on" ? "It answers every customer in their own language, shows the right pieces, bargains within your limits and takes the order. Pick a chat to read along or step in."
                    : data.settings.mode === "test" ? "It replies only to the numbers you choose. Everyone else's messages wait here for you."
                    : "Messages are saved here and you answer them yourself. Switch the assistant on when you are ready."}
                </p>
                {setupMissing && (
                  <p className="mt-4 max-w-lg rounded-lg bg-[#fff6d9] px-4 py-3 text-left text-sm leading-relaxed text-[#54656f]">
                    <span className="font-semibold text-[#111b21]">Finish connecting WhatsApp. </span>
                    {data.setup.missing.length > 0 && <>Add in Netlify, then redeploy: <span className="font-mono text-xs">{data.setup.missing.join(", ")}</span>. </>}
                    {!data.setup.ai && <>The AI key (ANTHROPIC_API_KEY) is missing, so the assistant cannot reply.</>}
                  </p>
                )}
                <div className="mt-7 grid w-full max-w-lg grid-cols-3 gap-2">
                  {stats.map((s) => (
                    <div key={s.l} className={`rounded-lg px-3 py-3 ${s.hot ? "bg-[#fff6d9]" : "bg-white"}`}>
                      <p className="text-2xl font-semibold text-[#111b21]">{s.n}</p><p className="mt-0.5 text-xs text-[#667781]">{s.l}</p>
                    </div>
                  ))}
                </div>
                <div className="mt-6 flex flex-wrap justify-center gap-2.5">
                  <button type="button" onClick={openTest} disabled={busy} className="inline-flex min-h-10 items-center gap-2 rounded-full bg-[#008069] px-5 text-sm font-medium text-white hover:bg-[#017561] disabled:opacity-50"><Svg size={18}>{I.spark}</Svg>Try the assistant</button>
                  <button type="button" onClick={() => setSheet("mode")} className="inline-flex min-h-10 items-center rounded-full border border-[#d1d7db] bg-white px-5 text-sm font-medium text-[#008069] hover:bg-[#f5f6f6]">Choose who it answers</button>
                </div>
                <p className="mt-10 flex items-center gap-1.5 text-xs text-[#8696a0]"><svg width="10" height="12" viewBox="0 0 10 12" fill="currentColor" aria-hidden><path d="M5 0a3.5 3.5 0 0 0-3.5 3.5V5H1a1 1 0 0 0-1 1v5a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1h-.5V3.5A3.5 3.5 0 0 0 5 0zm2 5H3V3.5a2 2 0 1 1 4 0z" /></svg>Your floor prices and notes are never shown to customers</p>
              </div>
            ) : (
              <>
                <div className="flex min-h-0 min-w-0 flex-col bg-[#efeae2]">
                  <div className="flex shrink-0 items-center gap-2.5 bg-[#008069] px-2 pb-2 pt-[calc(0.5rem+env(safe-area-inset-top))] text-white lg:h-[59px] lg:bg-[#f0f2f5] lg:px-4 lg:pt-2 lg:text-[#111b21]">
                    <button type="button" onClick={() => choose("")} aria-label="Back to chats" className={`${iconBtn} -mr-1 shrink-0 lg:hidden`}><Svg w={2}>{I.back}</Svg></button>
                    <button type="button" onClick={() => setShowSide(true)} className="flex min-w-0 flex-1 items-center gap-3 text-left xl:pointer-events-none" aria-label="About this chat">
                      <Avatar c={convo} size={40} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-base font-medium">{title(convo)}</span>
                        <span className="block truncate text-[0.8125rem] opacity-80 lg:text-[#667781] lg:opacity-100">
                          {typing ? <span className="font-medium text-[#d9fdd3] lg:text-[#00a884]">typing…</span>
                            : sim ? "Nothing here is sent to WhatsApp"
                            : <>{convo.name ? `${prettyPhone(convo.phone)} · ` : ""}{convo.status === "human" ? "You are replying" : answering ? "Assistant is replying" : "Waiting for you"}</>}
                        </span>
                      </span>
                    </button>
                    {sim ? (
                      <button type="button" disabled={busy} onClick={() => { setPending((l) => l.filter((p) => p.convoId !== open)); act(async () => { const r = await simReset(); return "error" in r ? r : { ok: true as const }; }); }} className="inline-flex min-h-8 shrink-0 items-center rounded-full border border-current/30 px-3.5 text-xs font-medium lg:border-[#d1d7db] lg:text-[#008069]">Start again</button>
                    ) : convo.status === "human" ? (
                      <button type="button" disabled={busy} onClick={() => act(() => handBack(convo.id))} className="inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-full bg-white px-3.5 text-xs font-medium text-[#008069] lg:bg-[#008069] lg:text-white"><Svg size={14} w={2}>{I.spark}</Svg>Hand back</button>
                    ) : (
                      <button type="button" disabled={busy} onClick={() => act(() => takeOver(convo.id))} className="inline-flex min-h-8 shrink-0 items-center rounded-full bg-white px-3.5 text-xs font-medium text-[#008069] lg:bg-[#008069] lg:text-white">Take over</button>
                    )}
                    <button type="button" onClick={() => setShowSide(true)} aria-label="About this chat" className={`${iconBtn} shrink-0 xl:hidden`}><Svg>{I.info}</Svg></button>
                  </div>

                  {convo.needsOwner && !sim && (
                    <div className="flex shrink-0 items-start gap-3 bg-[#fff6d9] px-4 py-2.5 text-sm text-[#54656f] shadow-[0_1px_2px_rgb(11_20_26/0.08)]">
                      <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-[#f0b330]" />
                      <p className="min-w-0 flex-1 leading-relaxed"><span className="font-semibold text-[#111b21]">Needs you:</span> {convo.needsOwner}</p>
                      <button type="button" disabled={busy} onClick={() => done(convo.id)} className="shrink-0 font-semibold text-[#008069] hover:underline">Done</button>
                    </div>
                  )}

                  <div className="min-h-0 flex-1 overflow-y-auto px-[4%] py-3 lg:px-[7%]" style={{ backgroundImage: WALL, backgroundSize: "200px 200px" }}>
                    {count === 0 && (
                      <p className="mx-auto mt-10 max-w-xs rounded-[7.5px] bg-[#ffeecd] px-4 py-2.5 text-center text-[0.8125rem] leading-relaxed text-[#54656f]">
                        {sim ? "Write as a customer would: “Hi”, “show me a red saree under 8000”, “too expensive”. In any language." : "Loading messages…"}
                      </p>
                    )}
                    <ul className="mx-auto max-w-[920px]">
                      {messages.map((m, i) => {
                        const d = dayLabel(m.createdAt);
                        const sep = d !== lastDay;
                        lastDay = d;
                        const prev = messages[i - 1];
                        const first = sep || !prev || prev.kind === "note" || prev.direction !== m.direction || prev.sender !== m.sender;
                        return (
                          <div key={m.id} className="contents">
                            {sep && <li className="sticky top-0 z-10 py-2 text-center"><span className={`rounded-[7.5px] bg-white px-3 py-1.5 text-[0.75rem] text-[#54656f] ${bubbleShadow}`}>{d}</span></li>}
                            <Bubble m={m} convoId={convo.id} sim={sim} first={first} onButton={tapButton} />
                          </div>
                        );
                      })}
                      {waiting.map((p) => <PendingBubble key={p.id} p={p} onRetry={() => { setDraft(p.body); setPending((l) => l.filter((x) => x.id !== p.id)); boxRef.current?.focus(); }} />)}
                      {typing && (
                        <li className="mt-2.5 flex justify-end">
                          <span className={`relative inline-flex items-center gap-1 rounded-[7.5px] rounded-tr-none bg-[#d9fdd3] px-4 py-3 ${bubbleShadow}`} aria-label="Assistant is typing">
                            <TailOut />
                            {[0, 1, 2].map((i) => <span key={i} className="h-2 w-2 animate-bounce rounded-full bg-[#8696a0]" style={{ animationDelay: `${i * 140}ms` }} />)}
                          </span>
                        </li>
                      )}
                    </ul>
                    <div ref={endRef} />
                  </div>

                  <div className="shrink-0 bg-[#f0f2f5] px-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] pt-2 sm:px-4">
                    {msg && <p role="alert" className="mx-auto mb-2 max-w-[920px] rounded-lg bg-[#fde8ec] px-3.5 py-2 text-sm text-[#ea0038]">{msg}</p>}
                    {!sim && !windowOpen ? (
                      <p className="mx-auto max-w-[920px] rounded-lg bg-white px-4 py-3 text-center text-sm leading-relaxed text-[#667781]">
                        The customer last wrote more than 24 hours ago. WhatsApp only allows free replies within 24 hours, so wait for them to write again.
                      </p>
                    ) : (
                      <form onSubmit={(e) => { e.preventDefault(); send(); }} className="mx-auto flex max-w-[920px] items-end gap-2">
                        {sim && (
                          <>
                            <button type="button" onClick={() => fileRef.current?.click()} aria-label="Send a photo as the customer" className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-[#54656f] hover:bg-black/5"><Svg size={24} w={1.8}><path d="M12 5v14M5 12h14" /></Svg></button>
                            <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => { attach(e.target.files?.[0]); e.target.value = ""; }} />
                          </>
                        )}
                        <textarea ref={boxRef} value={draft} rows={1} maxLength={4000} aria-label="Message"
                          onChange={(e) => { setDraft(e.target.value); e.target.style.height = ""; e.target.style.height = `${Math.min(e.target.scrollHeight, 140)}px`; }}
                          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }}
                          placeholder={sim ? "Type as a customer" : convo.status === "ai" ? "Type a message (this takes over from the assistant)" : "Type a message"}
                          className="max-h-[140px] min-h-11 flex-1 resize-none rounded-[22px] bg-white px-4 py-[11px] text-[0.9375rem] leading-normal outline-none placeholder:text-[#667781]" />
                        <button type="submit" disabled={!draft.trim()} aria-label="Send" className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-[#00a884] text-white transition hover:bg-[#008f72] active:scale-95 disabled:bg-[#8696a0]">
                          <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden><path d="M3.4 20.4l17.8-8.1a.35.35 0 0 0 0-.64L3.4 3.6a.35.35 0 0 0-.48.42L5.3 11.1l8.2.9-8.2.9-2.38 7.08a.35.35 0 0 0 .48.42z" /></svg>
                        </button>
                      </form>
                    )}
                  </div>
                </div>

                <aside className="hidden min-h-0 border-l border-[#e9edef] xl:block" aria-label="About this chat"><SidePanel convo={convo} side={data.side} answers={answering} /></aside>
                {showSide && (
                  <div className="fixed inset-0 z-[60] flex justify-end bg-[#0b141a]/40 xl:hidden" onClick={() => setShowSide(false)}>
                    <div className="h-full w-full max-w-[380px] pt-[env(safe-area-inset-top)] shadow-2xl" onClick={(e) => e.stopPropagation()}><SidePanel convo={convo} side={data.side} answers={answering} onClose={() => setShowSide(false)} /></div>
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      </div>

      {/* new-message cards */}
      <div className="pointer-events-none fixed inset-x-3 top-[calc(0.75rem+env(safe-area-inset-top))] z-[80] flex flex-col items-end gap-2 sm:left-auto sm:right-5 sm:w-[360px]" aria-live="polite">
        {toasts.map((t) => (
          <button key={t.id} type="button" onClick={() => { setToasts((x) => x.filter((y) => y.id !== t.id)); choose(t.convoId); }}
            className="pop-in pointer-events-auto flex w-full items-start gap-3 rounded-xl bg-white p-3 text-left text-[#111b21] shadow-[0_10px_32px_rgb(11_20_26/0.22)]">
            <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-full text-white ${t.urgent ? "bg-[#f0b330]" : "bg-[#25d366]"}`}><Svg size={18}>{t.urgent ? I.bell : I.chats}</Svg></span>
            <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{t.title}</span><span className="line-clamp-2 text-sm leading-snug text-[#667781]">{t.body}</span></span>
          </button>
        ))}
      </div>

      {sheet === "mode" && <BotSettings settings={data.settings} onClose={() => setSheet("")} onSaved={(s) => setData((d) => ({ ...d, settings: s }))} />}
      {sheet === "alerts" && <AlertsSheet a={alerts} onClose={() => setSheet("")} />}
    </div>
  );
}
