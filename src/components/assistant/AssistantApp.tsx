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
const inr = (n: number) => "₹" + Math.round(n).toLocaleString("en-IN");
const isSim = (c: { phone: string }) => c.phone.startsWith("sim:");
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
  primary: "inline-flex min-h-10 items-center justify-center gap-2 rounded-full bg-peacock px-4 text-sm font-semibold text-white transition hover:bg-peacock-dark active:scale-[0.98] disabled:opacity-50",
  quiet: "inline-flex min-h-10 items-center justify-center gap-2 rounded-full border border-line bg-white px-4 text-sm font-semibold text-ink transition hover:border-peacock hover:text-peacock active:scale-[0.98] disabled:opacity-50",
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
  if (status === "failed") return <span className="font-semibold text-rose">Not sent</span>;
  if (status === "sending") return <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="opacity-60" aria-label="Sending"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" strokeLinecap="round" /></svg>;
  if (!status) return null;
  const two = status === "delivered" || status === "read";
  return (
    <svg width="16" height="11" viewBox="0 0 16 11" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"
      className={status === "read" ? "text-[#2f8fd8]" : "opacity-60"} aria-label={status}>
      <path d="M1 6l3 3 6-7" />{two && <path d="M7 9l1 0 6-7" />}
    </svg>
  );
}

const modeText: Record<BotMode, { label: string; short: string; tone: string; dot: string }> = {
  off: { label: "Assistant is off", short: "Off", tone: "bg-line/70 text-ink", dot: "bg-muted" },
  test: { label: "Test numbers only", short: "Testing", tone: "bg-marigold/25 text-amber", dot: "bg-marigold" },
  on: { label: "Assistant is live", short: "Live", tone: "bg-[#e3f1e8] text-[#17613a]", dot: "bg-[#2fa866]" },
};

function Avatar({ c, size = 44 }: { c: Conversation; size?: number }) {
  const letter = isSim(c) ? "T" : (c.name.trim()[0] || "#").toUpperCase();
  const hue = [...c.phone].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) % 360, 7);
  return (
    <span className="grid shrink-0 place-items-center rounded-full font-semibold text-white" aria-hidden
      style={{ width: size, height: size, fontSize: size * 0.4, background: isSim(c) ? "linear-gradient(135deg,#e9a23b,#8a5606)" : `linear-gradient(135deg,hsl(${hue} 38% 42%),hsl(${(hue + 40) % 360} 34% 26%))` }}>{letter}</span>
  );
}

// ---------- one message ----------
function Bubble({ m, convoId, sim, first, onButton }: { m: ChatMessage; convoId: string; sim: boolean; first: boolean; onButton: (id: string, title: string) => void }) {
  const [en, setEn] = useState<string | null>(typeof m.meta.en === "string" ? m.meta.en : null);
  const [busy, setBusy] = useState(false);
  if (m.kind === "note") {
    return <li className="mx-auto my-1 max-w-[92%] rounded-full bg-white/70 px-3.5 py-1.5 text-center text-xs leading-relaxed text-amber ring-1 ring-marigold/30 backdrop-blur">{m.body}</li>;
  }
  const mine = m.direction === "out";
  const owner = m.sender === "owner";
  const tone = !mine ? "bg-white text-ink ring-1 ring-black/[0.06]" : owner ? "bg-peacock text-white" : "bg-[#dff0e5] text-ink ring-1 ring-[#1f7a4d]/10";
  const image = m.kind === "image" || m.kind === "card"
    ? (typeof m.meta.image === "string" ? m.meta.image : typeof m.meta.dataUrl === "string" ? m.meta.dataUrl : typeof m.meta.mediaId === "string" ? `/api/admin/wa-media/${m.meta.mediaId}` : "")
    : "";
  const buttons = Array.isArray(m.meta.buttons) ? (m.meta.buttons as string[]) : [];
  const code = typeof m.meta.code === "string" ? m.meta.code : "";
  // Customer messages can be read in English with one tap (any language, including Hinglish).
  const foreign = !mine && m.kind === "text" && !m.meta.buttonId && m.body.trim().length > 3;
  async function toEnglish() {
    setBusy(true);
    const r = await translateMessage(convoId, m.id).catch(() => null);
    if (r && "ok" in r) setEn(r.text);
    setBusy(false);
  }
  return (
    <li className={`flex ${mine ? "justify-end" : "justify-start"} ${first ? "mt-3" : "mt-1"}`}>
      <div className={`max-w-[88%] sm:max-w-[72%] xl:max-w-[62%] ${m.kind === "card" ? "w-[280px]" : ""}`}>
        {mine && first && (
          <p className="mb-1 flex items-center justify-end gap-1 text-[0.6875rem] font-semibold text-muted">
            {owner ? "You" : <><span className="text-[#1f7a4d]"><Svg size={12} w={2}>{I.spark}</Svg></span>Assistant</>}
          </p>
        )}
        <div className={`overflow-hidden rounded-[20px] ${mine ? (first ? "rounded-tr-md" : "") : first ? "rounded-tl-md" : ""} ${tone} shadow-[0_1px_1.5px_rgb(0_0_0/0.05)]`}>
          {image && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={image} alt={m.kind === "card" ? "Product photo" : "Photo"} loading="lazy" className="block max-h-[340px] w-full bg-tint object-contain" />
          )}
          {(m.body || m.kind === "card") && (
            <div className="whitespace-pre-wrap break-words px-3.5 py-2 text-[0.9375rem] leading-relaxed">
              <Rich text={m.body} />
              {typeof m.meta.footer === "string" && <p className="mt-1 text-xs opacity-60">{m.meta.footer}</p>}
            </div>
          )}
          {m.kind === "card" && buttons.length > 0 && (
            <div className="grid divide-y divide-black/10 border-t border-black/10 text-center text-sm font-semibold text-[#1a73a8]">
              {buttons.map((b, i) => sim ? (
                <button key={b} type="button" onClick={() => onButton(`${i === 0 ? "buy" : "photos"}:${code}`, b)} className="min-h-10 hover:bg-black/5">{b}</button>
              ) : <span key={b} className="grid min-h-9 place-items-center">{b}</span>)}
            </div>
          )}
        </div>
        {en && <p className="mt-1 rounded-xl bg-white/80 px-3 py-1.5 text-xs leading-relaxed text-muted ring-1 ring-line"><span className="font-semibold text-ink">English:</span> {en}</p>}
        <p className={`mt-0.5 flex items-center gap-1.5 px-1 text-[0.6875rem] text-muted ${mine ? "justify-end" : ""}`}>
          {clock(m.createdAt)}{mine && !sim && <Ticks status={m.status} />}
          {m.status === "failed" && typeof m.meta.error === "string" && <span className="max-w-[16rem] truncate text-rose/80" title={m.meta.error}>· {m.meta.error}</span>}
          {foreign && !en && <button type="button" onClick={toEnglish} disabled={busy} className="font-semibold text-peacock underline underline-offset-2">{busy ? "Translating…" : "Translate"}</button>}
        </p>
      </div>
    </li>
  );
}

/** A message the owner just sent, shown at once while the server catches up. */
function PendingBubble({ p, onRetry }: { p: Pending; onRetry: () => void }) {
  const mine = p.side === "out";
  return (
    <li className={`mt-1 flex ${mine ? "justify-end" : "justify-start"}`}>
      <div className="max-w-[88%] sm:max-w-[72%] xl:max-w-[62%]">
        <div className={`overflow-hidden rounded-[20px] ${mine ? "bg-peacock text-white" : "bg-white text-ink ring-1 ring-black/[0.06]"} ${p.failed ? "opacity-70" : ""} shadow-[0_1px_1.5px_rgb(0_0_0/0.05)]`}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {p.image && <img src={p.image} alt="Photo" className="block max-h-[340px] w-full bg-tint object-contain" />}
          {p.body && <div className="whitespace-pre-wrap break-words px-3.5 py-2 text-[0.9375rem] leading-relaxed">{p.body}</div>}
        </div>
        <p className={`mt-0.5 flex items-center gap-1.5 px-1 text-[0.6875rem] text-muted ${mine ? "justify-end" : ""}`}>
          {p.failed
            ? <><span className="font-semibold text-rose">{p.failed}</span><button type="button" onClick={onRetry} className="font-semibold text-peacock underline underline-offset-2">Edit and resend</button></>
            : <>{clock(p.at)}<Ticks status="sending" /></>}
        </p>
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
function SidePanel({ convo, side, onClose }: { convo: Conversation; side: Side; onClose?: () => void }) {
  const sim = isSim(convo);
  const left = convo.lastInboundAt ? DAY - (Date.now() - new Date(convo.lastInboundAt).getTime()) : 0;
  const hours = Math.max(0, Math.floor(left / 3600000)), mins = Math.max(0, Math.floor((left % 3600000) / 60000));
  return (
    <div className="flex h-full min-h-0 flex-col bg-[#fafaf7]">
      <div className="flex items-center justify-between px-5 pt-5">
        <p className="text-sm font-semibold text-muted">About this chat</p>
        {onClose && <button type="button" onClick={onClose} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-full text-muted hover:bg-mist"><Svg size={18} w={2}>{I.close}</Svg></button>}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6">
        <div className="mt-4 flex flex-col items-center text-center">
          <Avatar c={convo} size={72} />
          <p className="display mt-3 text-[1.45rem]">{title(convo)}</p>
          {sim ? <p className="mt-0.5 text-sm text-muted">You, pretending to be a customer</p>
            : <a href={`https://wa.me/${convo.phone}`} target="_blank" rel="noopener noreferrer" className="mt-0.5 text-sm font-medium text-peacock underline underline-offset-4">{prettyPhone(convo.phone)}</a>}
          <div className="mt-3 flex flex-wrap justify-center gap-1.5">
            <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${convo.status === "human" ? "bg-peacock text-white" : "bg-[#e3f1e8] text-[#17613a]"}`}>{convo.status === "human" ? "You are replying" : "Assistant is replying"}</span>
            {convo.language && <span className="rounded-full bg-white px-2.5 py-1 text-xs font-semibold text-muted ring-1 ring-line">{convo.language}</span>}
          </div>
        </div>

        {!sim && (
          <section className="mt-6 rounded-2xl bg-white p-4 ring-1 ring-line/80">
            <p className="text-sm font-semibold">Free reply window</p>
            {left > 0 ? (
              <>
                <p className="mt-0.5 text-xs leading-relaxed text-muted">You can reply for another {hours ? `${hours}h ` : ""}{mins}m. WhatsApp resets this each time the customer writes.</p>
                <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-mist"><div className="h-full rounded-full bg-peacock" style={{ width: `${Math.min(100, (left / DAY) * 100)}%` }} /></div>
              </>
            ) : <p className="mt-0.5 text-xs leading-relaxed text-muted">Closed. The customer last wrote more than 24 hours ago, so a free reply is not allowed until they write again.</p>}
          </section>
        )}

        {side?.order && (
          <section className="mt-3 rounded-2xl bg-deep p-4 text-cream">
            <p className="text-xs font-semibold text-marigold">Order from this chat</p>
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
            <p className="text-sm font-semibold">The assistant asked you</p>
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
  const [filter, setFilter] = useState<"all" | "needs" | "mine">("all");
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
  const [a, b] = brand.split("&").map((s) => s.trim());

  const load = useCallback(async (id = openRef.current) => {
    try {
      const res = await fetch(`/api/admin/inbox${id ? `?c=${encodeURIComponent(id)}` : ""}`, { cache: "no-store" });
      if (res.status === 401) { window.location.href = "/admin/login?next=/assistant"; return; }
      const json = (await res.json()) as Data;
      if (!res.ok) return setMsg(json.error || "Could not load the chats.");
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
    const r = await fn().catch(() => ({ error: "That did not work. Check the internet and try again." }));
    if ("error" in r) setMsg(r.error);
    await load();
    setBusy(false);
  };

  /** Show the message at once, then send it. Several can be on their way at the same time. */
  async function deliver(p: Pending, fn: () => Promise<Done | { ok: true; id: string }>) {
    setPending((list) => [...list, p]);
    setMsg("");
    const r = await fn().catch(() => ({ error: "Not sent. Check the internet." }));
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
    const existing = data.conversations.find(isSim);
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
    const base = filter === "needs" ? needs : filter === "mine" ? real.filter((c) => c.status === "human") : data.conversations;
    const q = query.trim().toLowerCase();
    if (!q) return base;
    const digits = q.replace(/\D/g, "");
    return base.filter((c) => title(c).toLowerCase().includes(q) || c.lastPreview.toLowerCase().includes(q) || (digits.length > 2 && c.phone.includes(digits)));
  }, [filter, needs, real, data.conversations, query]);

  const mode = modeText[data.settings.mode];
  const windowOpen = convo?.lastInboundAt ? Date.now() - new Date(convo.lastInboundAt).getTime() < DAY : false;
  const last = messages.filter((m) => m.kind !== "note").at(-1);
  const answering = Boolean(convo && convo.status === "ai" && (sim || data.settings.mode === "on" || (data.settings.mode === "test" && data.settings.testNumbers.includes(convo.phone))));
  const typing = answering && ((last?.direction === "in" && Date.now() - new Date(last.createdAt).getTime() < 90_000) || waiting.some((p) => p.side === "in" && !p.failed));
  fastRef.current = typing || pending.some((p) => !p.failed);
  const setupMissing = data.setup.missing.length > 0 || !data.setup.ai;
  const stats = [
    { n: real.filter((c) => sameDay(c.lastMessageAt)).length, l: "Chats today" },
    { n: real.filter((c) => c.state?.orderId).length, l: "Orders taken" },
    { n: needs.length, l: "Need you", hot: needs.length > 0 },
  ];
  const alertsOff = alerts.status !== "on";

  const railBtn = (on: boolean) => `relative grid h-12 w-12 place-items-center rounded-2xl transition ${on ? "bg-cream/12 text-marigold" : "text-cream/60 hover:bg-cream/8 hover:text-cream"}`;
  let lastDay = "";
  return (
    <div className="flex h-dvh overflow-hidden bg-deep text-ink">
      {/* rail: computer only */}
      <nav aria-label="Sales assistant" className="on-dark hidden w-[76px] shrink-0 flex-col items-center gap-1.5 py-5 lg:flex">
        <span className="mb-4 grid h-11 w-11 place-items-center" title={brand}>
          <svg width="36" height="36" viewBox="0 0 64 64" aria-hidden><path d="M32 8 50 32 32 56 14 32Z" fill="none" stroke="#e9a23b" strokeWidth="3.5" /><path d="M32 22 40 32 32 42 24 32Z" fill="#e9a23b" /></svg>
        </span>
        <button type="button" title="Chats" aria-label="Chats" onClick={() => choose("")} className={railBtn(!sim)}>
          <Svg size={22}>{I.chats}</Svg>
          {needs.length > 0 && <span className="absolute right-1 top-1 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-marigold px-1 text-[0.625rem] font-bold text-ink">{needs.length}</span>}
        </button>
        <button type="button" title="Try the assistant" aria-label="Try the assistant" onClick={openTest} className={railBtn(sim)}><Svg size={22}>{I.spark}</Svg></button>
        <button type="button" title="Notifications" aria-label="Notifications" onClick={() => setSheet("alerts")} className={railBtn(sheet === "alerts")}>
          <Svg size={22}>{I.bell}</Svg>
          {alertsOff && <span className="absolute right-2.5 top-2.5 h-2 w-2 rounded-full bg-marigold" />}
        </button>
        <button type="button" title="Who the assistant answers" aria-label="Who the assistant answers" onClick={() => setSheet("mode")} className={railBtn(sheet === "mode")}><Svg size={22}>{I.dial}</Svg></button>
        <a href="/admin" title="Owner studio" aria-label="Owner studio" className={`${railBtn(false)} mt-auto`}><Svg size={22}>{I.studio}</Svg></a>
      </nav>

      <div className="flex min-w-0 flex-1 lg:py-2.5 lg:pr-2.5">
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] overflow-hidden bg-white lg:grid-cols-[380px_minmax(0,1fr)] lg:rounded-[26px]">
          {/* chats */}
          <section className={`flex min-h-0 min-w-0 flex-col border-line/80 lg:border-r ${open ? "max-lg:hidden" : ""}`} aria-label="Chats">
            {/* phone header */}
            <header className="on-dark bg-deep px-4 pb-4 pt-[calc(0.85rem+env(safe-area-inset-top))] text-cream lg:hidden">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-marigold">Sales assistant</p>
                  <p className="display truncate text-[1.6rem]">{a} <em className="text-marigold">&amp;</em> {b}</p>
                </div>
                <div className="flex shrink-0 items-center">
                  <button type="button" aria-label="Try the assistant" onClick={openTest} className="grid h-11 w-11 place-items-center rounded-full text-cream/80"><Svg size={22}>{I.spark}</Svg></button>
                  <button type="button" aria-label="Notifications" onClick={() => setSheet("alerts")} className="relative grid h-11 w-11 place-items-center rounded-full text-cream/80">
                    <Svg size={22}>{I.bell}</Svg>{alertsOff && <span className="absolute right-2.5 top-2.5 h-2 w-2 rounded-full bg-marigold" />}
                  </button>
                  <a href="/admin" aria-label="Owner studio" className="grid h-11 w-11 place-items-center rounded-full text-cream/80"><Svg size={22}>{I.studio}</Svg></a>
                </div>
              </div>
              <div className="mt-3.5 grid grid-cols-3 gap-2">
                {stats.map((s) => (
                  <div key={s.l} className={`rounded-2xl px-3 py-2.5 ${s.hot ? "bg-marigold text-ink" : "bg-cream/8"}`}>
                    <p className="display text-2xl leading-none">{s.n}</p><p className={`mt-1 text-[0.6875rem] font-semibold ${s.hot ? "" : "text-cream/60"}`}>{s.l}</p>
                  </div>
                ))}
              </div>
            </header>
            {/* computer header */}
            <header className="hidden px-5 pb-1 pt-6 lg:block">
              <p className="text-xs font-semibold text-amber">Sales assistant</p>
              <h1 className="display mt-0.5 text-[1.9rem]">{a} <em className="text-amber">&amp;</em> {b}</h1>
              <div className="mt-4 grid grid-cols-3 gap-2">
                {stats.map((s) => (
                  <div key={s.l} className={`rounded-2xl px-3 py-2.5 ${s.hot ? "bg-marigold text-ink" : "bg-mist"}`}>
                    <p className="display text-[1.6rem] leading-none">{s.n}</p><p className={`mt-1 text-[0.6875rem] font-semibold ${s.hot ? "" : "text-muted"}`}>{s.l}</p>
                  </div>
                ))}
              </div>
            </header>

            <div className="px-4 pt-3.5 lg:px-5">
              <button type="button" onClick={() => setSheet("mode")} className={`flex min-h-11 w-full items-center gap-2.5 rounded-2xl px-3.5 text-left text-sm font-semibold ${mode.tone}`}>
                <span className="relative flex h-2.5 w-2.5">
                  {data.settings.mode === "on" && <span className="absolute inset-0 animate-ping rounded-full bg-[#2fa866] opacity-60" />}
                  <span className={`relative h-2.5 w-2.5 rounded-full ${mode.dot}`} />
                </span>
                <span className="flex-1">{mode.label}</span>
                <span className="text-xs font-semibold underline underline-offset-4 opacity-80">Change</span>
              </button>
              <label className="relative mt-2.5 block">
                <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted"><Svg size={17} w={2}>{I.search}</Svg></span>
                <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search name, number or message" aria-label="Search chats"
                  className="h-11 w-full rounded-2xl border border-transparent bg-mist pl-10 pr-3 text-[0.9375rem] outline-none transition placeholder:text-muted/80 focus:border-peacock focus:bg-white" />
              </label>
              <div className="mt-2.5 flex gap-1.5 pb-2.5">
                {([["all", "All", 0], ["needs", "Needs you", needs.length], ["mine", "Yours", real.filter((c) => c.status === "human").length]] as const).map(([k, l, n]) => (
                  <button key={k} type="button" onClick={() => setFilter(k)} aria-pressed={filter === k}
                    className={`inline-flex min-h-9 items-center gap-1.5 rounded-full px-3.5 text-sm font-semibold transition ${filter === k ? "bg-ink text-white" : "text-muted hover:bg-mist"}`}>
                    {l}{n > 0 && <span className={`rounded-full px-1.5 text-xs ${k === "needs" && filter !== k ? "bg-marigold text-ink" : "opacity-70"}`}>{n}</span>}
                  </button>
                ))}
              </div>
            </div>

            <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] lg:px-2.5">
              {list.length === 0 && (
                <li className="grid place-items-center px-6 py-14 text-center">
                  <span className="grid h-14 w-14 place-items-center rounded-full bg-tint text-peacock"><Svg size={24}>{I.chats}</Svg></span>
                  <p className="display mt-4 text-xl">{query ? "No match" : filter === "all" ? "No chats yet" : "Nothing here"}</p>
                  <p className="mt-1 max-w-[17rem] text-sm leading-relaxed text-muted">{query ? "Try a name, part of a number, or a word from the chat." : filter === "all" ? "When a customer writes to your WhatsApp number, the chat appears here." : filter === "needs" ? "No chat is waiting for you right now." : "You have not taken over any chat."}</p>
                  {!query && filter === "all" && <button type="button" onClick={openTest} className={`${btn.primary} mt-5`}>Try the assistant</button>}
                </li>
              )}
              {list.map((c) => (
                <li key={c.id}>
                  <button type="button" onClick={() => choose(c.id)} aria-current={open === c.id ? "true" : undefined}
                    className={`flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left transition ${open === c.id ? "bg-tint/70" : "hover:bg-mist"}`}>
                    <span className="relative">
                      <Avatar c={c} size={48} />
                      {!isSim(c) && c.status === "ai" && <span className="absolute -bottom-0.5 -right-0.5 grid h-5 w-5 place-items-center rounded-full bg-[#1f7a4d] text-white ring-2 ring-white" title="Assistant is replying"><Svg size={11} w={2.4}>{I.spark}</Svg></span>}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline justify-between gap-2">
                        <span className={`truncate text-[0.9375rem] ${c.unread ? "font-bold" : "font-semibold"}`}>{title(c)}</span>
                        <span className={`shrink-0 text-xs ${c.unread ? "font-bold text-peacock" : "text-muted"}`}>{when(c.lastMessageAt)}</span>
                      </span>
                      <span className="mt-0.5 flex items-center justify-between gap-2">
                        <span className={`truncate text-sm ${c.unread ? "font-semibold text-ink" : "text-muted"}`}>{c.lastPreview || (isSim(c) ? "Talk to the assistant as a customer" : "New chat")}</span>
                        {c.unread > 0 && <span className="grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-peacock px-1.5 text-[0.6875rem] font-bold text-white">{c.unread}</span>}
                      </span>
                      {!isSim(c) && (c.needsOwner || c.status === "human" || c.state?.orderId) && (
                        <span className="mt-1.5 flex flex-wrap gap-1.5">
                          {c.needsOwner && <span className="rounded-full bg-marigold px-2 py-px text-[0.6875rem] font-bold text-ink">Needs you</span>}
                          {c.status === "human" && <span className="rounded-full bg-peacock/10 px-2 py-px text-[0.6875rem] font-bold text-peacock">You are replying</span>}
                          {c.state?.orderId && <span className="rounded-full bg-[#e3f1e8] px-2 py-px text-[0.6875rem] font-bold text-[#17613a]">Order placed</span>}
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>

          {/* the chat */}
          <section className={`min-h-0 min-w-0 ${open ? "max-lg:fixed max-lg:inset-0 max-lg:z-50 max-lg:bg-white" : "max-lg:hidden"} ${convo ? "grid grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] xl:grid-cols-[minmax(0,1fr)_330px]" : "flex"}`} aria-label="Conversation">
            {!convo ? (
              <div className="relative flex flex-1 items-center justify-center overflow-y-auto bg-[#f4f1ea] px-8 py-10" style={{ backgroundImage: "radial-gradient(rgb(15 68 67 / 0.05) 1px, transparent 1px)", backgroundSize: "20px 20px" }}>
                <div className="w-full max-w-xl">
                  <span className={`inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-bold ${mode.tone}`}><span className={`h-2 w-2 rounded-full ${mode.dot}`} />{mode.label}</span>
                  <h2 className="display mt-4 text-[2.6rem] leading-[1.05]">
                    {data.settings.mode === "on" ? <>Your assistant is <em className="text-amber">selling</em> right now.</> : data.settings.mode === "test" ? <>Your assistant is ready for a <em className="text-amber">trial run</em>.</> : <>Your assistant is <em className="text-amber">resting</em>.</>}
                  </h2>
                  <p className="mt-3 max-w-md leading-relaxed text-muted">
                    {data.settings.mode === "on" ? "It answers every customer in their own language, shows the right pieces, bargains within your limits and takes the order. Pick a chat to read along or step in."
                      : data.settings.mode === "test" ? "It replies only to the numbers you choose. Everyone else's messages wait here for you."
                      : "Messages are saved here and you answer them yourself. Switch the assistant on when you are ready."}
                  </p>
                  {setupMissing && (
                    <p className="mt-4 rounded-2xl border border-marigold/50 bg-white/70 px-4 py-3 text-sm leading-relaxed">
                      <span className="font-semibold">Finish connecting WhatsApp. </span>
                      {data.setup.missing.length > 0 && <>Add in Netlify, then redeploy: <span className="font-mono text-xs">{data.setup.missing.join(", ")}</span>. </>}
                      {!data.setup.ai && <>The AI key (ANTHROPIC_API_KEY) is missing, so the assistant cannot reply.</>}
                    </p>
                  )}
                  <div className="mt-6 flex flex-wrap gap-2.5">
                    <button type="button" onClick={openTest} disabled={busy} className={btn.gold}><Svg size={18}>{I.spark}</Svg>Try the assistant</button>
                    <button type="button" onClick={() => setSheet("mode")} className={`${btn.quiet} !min-h-11 !px-5`}>Choose who it answers</button>
                  </div>
                  <ol className="mt-9 grid gap-3 sm:grid-cols-3">
                    {[["Add your number", "Open “Choose who it answers”, pick Test numbers only, and add your own WhatsApp number."],
                      ["Message the store", "From that phone, send “Hi” to your store’s WhatsApp number."],
                      ["Watch it here", "The chat appears on the left within seconds, with every reply the assistant sends."]].map(([t, d], i) => (
                      <li key={t} className="rounded-2xl bg-white/80 p-4 ring-1 ring-line/70">
                        <span className="display grid h-8 w-8 place-items-center rounded-full bg-peacock text-white">{i + 1}</span>
                        <p className="mt-3 text-sm font-bold">{t}</p>
                        <p className="mt-1 text-xs leading-relaxed text-muted">{d}</p>
                      </li>
                    ))}
                  </ol>
                </div>
              </div>
            ) : (
              <>
                <div className="flex min-h-0 min-w-0 flex-col">
                  <div className="flex items-center gap-3 border-b border-line/80 px-3 pb-2.5 pt-[calc(0.625rem+env(safe-area-inset-top))] sm:px-5 lg:pt-3.5">
                    <button type="button" onClick={() => choose("")} aria-label="Back to chats" className="-ml-1 grid h-10 w-10 shrink-0 place-items-center rounded-full hover:bg-mist lg:hidden"><Svg w={2}>{I.back}</Svg></button>
                    <Avatar c={convo} size={42} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-base font-bold">{title(convo)}</p>
                      <p className="truncate text-xs text-muted">
                        {typing ? <span className="font-semibold text-[#1f7a4d]">Assistant is typing…</span>
                          : sim ? "Nothing here is sent to WhatsApp"
                          : <>{convo.name ? `${prettyPhone(convo.phone)} · ` : ""}{convo.status === "human" ? "You are replying" : answering ? "Assistant is replying" : "Waiting for you"}</>}
                      </p>
                    </div>
                    {sim ? (
                      <button type="button" disabled={busy} onClick={() => { setPending((l) => l.filter((p) => p.convoId !== open)); act(async () => { const r = await simReset(); return "error" in r ? r : { ok: true as const }; }); }} className={`${btn.quiet} !min-h-9 !px-3.5 text-xs`}>Start again</button>
                    ) : convo.status === "human" ? (
                      <button type="button" disabled={busy} onClick={() => act(() => handBack(convo.id))} className={`${btn.quiet} !min-h-9 !px-3.5 text-xs`}>Hand back</button>
                    ) : (
                      <button type="button" disabled={busy} onClick={() => act(() => takeOver(convo.id))} className={`${btn.primary} !min-h-9 !px-4 text-xs`}>Take over</button>
                    )}
                    <button type="button" onClick={() => setShowSide(true)} aria-label="About this chat" className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-muted hover:bg-mist xl:hidden"><Svg>{I.info}</Svg></button>
                  </div>

                  {convo.needsOwner && !sim && (
                    <div className="flex items-start gap-3 border-b border-marigold/40 bg-marigold/15 px-4 py-2.5 text-sm sm:px-5">
                      <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-marigold" />
                      <p className="min-w-0 flex-1 leading-relaxed"><span className="font-bold">Needs you:</span> {convo.needsOwner}</p>
                      <button type="button" disabled={busy} onClick={() => act(() => clearNeed(convo.id))} className="shrink-0 font-bold text-peacock underline underline-offset-4">Done</button>
                    </div>
                  )}

                  <div className="min-h-0 flex-1 overflow-y-auto bg-[#f1ece3] px-3 py-4 sm:px-6" style={{ backgroundImage: "radial-gradient(rgb(15 68 67 / 0.05) 1px, transparent 1px)", backgroundSize: "20px 20px" }}>
                    {count === 0 && (
                      <p className="mx-auto mt-10 max-w-xs rounded-2xl bg-white/85 px-4 py-3 text-center text-sm leading-relaxed text-muted">
                        {sim ? "Write as a customer would: “Hi”, “show me a red saree under 8000”, “too expensive”. In any language." : "Loading messages…"}
                      </p>
                    )}
                    <ul className="mx-auto max-w-4xl">
                      {messages.map((m, i) => {
                        const d = dayLabel(m.createdAt);
                        const sep = d !== lastDay;
                        lastDay = d;
                        const prev = messages[i - 1];
                        const first = sep || !prev || prev.kind === "note" || prev.direction !== m.direction || prev.sender !== m.sender;
                        return (
                          <div key={m.id} className="contents">
                            {sep && <li className="py-2 text-center"><span className="rounded-full bg-white/90 px-3 py-1 text-[0.6875rem] font-semibold text-muted shadow-sm">{d}</span></li>}
                            <Bubble m={m} convoId={convo.id} sim={sim} first={first} onButton={tapButton} />
                          </div>
                        );
                      })}
                      {waiting.map((p) => <PendingBubble key={p.id} p={p} onRetry={() => { setDraft(p.body); setPending((l) => l.filter((x) => x.id !== p.id)); boxRef.current?.focus(); }} />)}
                      {typing && (
                        <li className="mt-3 flex justify-end">
                          <span className="inline-flex items-center gap-1 rounded-[20px] rounded-tr-md bg-[#dff0e5] px-4 py-3 ring-1 ring-[#1f7a4d]/10" aria-label="Assistant is typing">
                            {[0, 1, 2].map((i) => <span key={i} className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#1f7a4d]/70" style={{ animationDelay: `${i * 140}ms` }} />)}
                          </span>
                        </li>
                      )}
                    </ul>
                    <div ref={endRef} />
                  </div>

                  <div className="border-t border-line/80 bg-white px-2.5 pb-[calc(0.625rem+env(safe-area-inset-bottom))] pt-2.5 sm:px-4">
                    {msg && <p role="alert" className="mb-2 rounded-xl bg-rose/10 px-3.5 py-2 text-sm font-medium text-rose">{msg}</p>}
                    {!sim && !windowOpen ? (
                      <p className="rounded-2xl bg-mist px-4 py-3 text-sm leading-relaxed text-muted">
                        The customer last wrote more than 24 hours ago. WhatsApp only allows free replies within 24 hours; after that an approved template is needed.
                      </p>
                    ) : (
                      <form onSubmit={(e) => { e.preventDefault(); send(); }} className="mx-auto flex max-w-4xl items-end gap-2">
                        {sim && (
                          <>
                            <button type="button" onClick={() => fileRef.current?.click()} aria-label="Send a photo as the customer" className="grid h-12 w-12 shrink-0 place-items-center rounded-full text-muted hover:bg-mist"><Svg size={22}>{I.photo}</Svg></button>
                            <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => { attach(e.target.files?.[0]); e.target.value = ""; }} />
                          </>
                        )}
                        <textarea ref={boxRef} value={draft} rows={1} maxLength={4000} aria-label="Message"
                          onChange={(e) => { setDraft(e.target.value); e.target.style.height = ""; e.target.style.height = `${Math.min(e.target.scrollHeight, 140)}px`; }}
                          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }}
                          placeholder={sim ? "Type as a customer…" : convo.status === "ai" ? "Reply yourself (this takes over from the assistant)" : "Write a reply"}
                          className="max-h-[140px] min-h-12 flex-1 resize-none rounded-[24px] border border-transparent bg-mist px-4 py-3 text-[0.9375rem] leading-normal outline-none transition placeholder:text-muted/80 focus:border-peacock focus:bg-white" />
                        <button type="submit" disabled={!draft.trim()} aria-label="Send" className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-peacock text-white transition hover:bg-peacock-dark active:scale-95 disabled:bg-line disabled:text-muted">
                          <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden><path d="M3.4 20.4l17.8-8.1a.35.35 0 0 0 0-.64L3.4 3.6a.35.35 0 0 0-.48.42L5.3 11.1l8.2.9-8.2.9-2.38 7.08a.35.35 0 0 0 .48.42z" /></svg>
                        </button>
                      </form>
                    )}
                  </div>
                </div>

                <aside className="hidden min-h-0 border-l border-line/80 xl:block" aria-label="About this chat"><SidePanel convo={convo} side={data.side} /></aside>
                {showSide && (
                  <div className="fixed inset-0 z-[60] flex justify-end bg-deep/45 xl:hidden" onClick={() => setShowSide(false)}>
                    <div className="h-full w-full max-w-[360px] pt-[env(safe-area-inset-top)] shadow-2xl" onClick={(e) => e.stopPropagation()}><SidePanel convo={convo} side={data.side} onClose={() => setShowSide(false)} /></div>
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
            className={`pop-in pointer-events-auto flex w-full items-start gap-3 rounded-2xl p-3.5 text-left shadow-[0_12px_40px_rgb(8_38_37/0.28)] ring-1 ${t.urgent ? "bg-marigold text-ink ring-marigold" : "bg-white text-ink ring-line"}`}>
            <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-full ${t.urgent ? "bg-ink/10" : "bg-tint text-peacock"}`}><Svg size={18}>{t.urgent ? I.bell : I.chats}</Svg></span>
            <span className="min-w-0 flex-1"><span className="block truncate text-sm font-bold">{t.title}</span><span className="line-clamp-2 text-sm leading-snug opacity-80">{t.body}</span></span>
          </button>
        ))}
      </div>

      {sheet === "mode" && <BotSettings settings={data.settings} onClose={() => setSheet("")} onSaved={(s) => setData((d) => ({ ...d, settings: s }))} />}
      {sheet === "alerts" && <AlertsSheet a={alerts} onClose={() => setSheet("")} />}
    </div>
  );
}
