"use client";
// The owner's WhatsApp inbox: every chat, what the assistant said, and one tap to take over or hand back.
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { clearNeed, handBack, markRead, ownerReply, saveBot, simReset, simSend, takeOver, translateMessage } from "@/app/admin/inbox-actions";
import type { BotMode, ChatMessage, Conversation } from "@/lib/types";

type Settings = { mode: BotMode; testNumbers: string[] };
type Setup = { missing: string[]; ai: boolean };
type Data = { conversations: Conversation[]; settings: Settings; messages: ChatMessage[]; open: string; setup: Setup; error?: string };

const DAY = 24 * 60 * 60 * 1000;
const isSim = (c: { phone: string }) => c.phone.startsWith("sim:");
const title = (c: Conversation) => (isSim(c) ? "Test chat" : c.name || `+${c.phone}`);
const prettyPhone = (p: string) => (p.startsWith("91") && p.length === 12 ? `+91 ${p.slice(2, 7)} ${p.slice(7)}` : `+${p}`);

function when(iso: string) {
  const d = new Date(iso), now = new Date();
  const mins = Math.floor((now.getTime() - d.getTime()) / 60000);
  if (mins < 1) return "now";
  if (mins < 60) return `${mins}m`;
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
  if (now.getTime() - d.getTime() < 6 * DAY) return d.toLocaleDateString("en-IN", { weekday: "short" });
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}
const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
function dayLabel(iso: string) {
  const d = new Date(iso), now = new Date();
  if (d.toDateString() === now.toDateString()) return "Today";
  if (d.toDateString() === new Date(now.getTime() - DAY).toDateString()) return "Yesterday";
  return d.toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long" });
}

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
  if (!status) return null;
  const two = status === "delivered" || status === "read";
  return (
    <svg width="16" height="11" viewBox="0 0 16 11" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"
      className={status === "read" ? "text-[#2f8fd8]" : "opacity-60"} aria-label={status}>
      <path d="M1 6l3 3 6-7" />{two && <path d="M7 9l1 0 6-7" />}
    </svg>
  );
}

const modeText: Record<BotMode, { label: string; tone: string; dot: string }> = {
  off: { label: "Assistant is off", tone: "bg-line text-ink", dot: "bg-muted" },
  test: { label: "Assistant: test numbers only", tone: "bg-marigold/25 text-amber", dot: "bg-marigold" },
  on: { label: "Assistant is live", tone: "bg-[#e3f1e8] text-[#17613a]", dot: "bg-[#2fa866] pulse-ring" },
};

function Avatar({ c, size = 44 }: { c: Conversation; size?: number }) {
  const letter = isSim(c) ? "T" : (c.name.trim()[0] || "#").toUpperCase();
  const hue = [...c.phone].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) % 360, 7);
  return (
    <span className="grid shrink-0 place-items-center rounded-full font-semibold text-white" aria-hidden
      style={{ width: size, height: size, fontSize: size * 0.4, background: isSim(c) ? "var(--color-amber)" : `hsl(${hue} 32% 34%)` }}>{letter}</span>
  );
}

// ---------- one message ----------
function Bubble({ m, convoId, sim, onButton }: { m: ChatMessage; convoId: string; sim: boolean; onButton: (id: string, title: string) => void }) {
  const [en, setEn] = useState<string | null>(typeof m.meta.en === "string" ? m.meta.en : null);
  const [busy, setBusy] = useState(false);
  if (m.kind === "note") {
    return <li className="mx-auto max-w-[92%] rounded-lg bg-marigold/15 px-3 py-1.5 text-center text-xs leading-relaxed text-amber">{m.body}</li>;
  }
  const mine = m.direction === "out";
  const tone = !mine ? "bg-white ring-1 ring-line" : m.sender === "owner" ? "bg-peacock text-white" : "bg-[#dcefe3] text-ink";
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
    <li className={`flex ${mine ? "justify-end" : "justify-start"}`}>
      <div className={`max-w-[86%] sm:max-w-[70%] ${m.kind === "card" ? "w-[270px]" : ""}`}>
        {mine && m.sender !== "owner" && m.kind !== "card" && <p className="mb-0.5 text-right text-[0.6875rem] font-medium text-muted">Assistant</p>}
        {mine && m.sender === "owner" && <p className="mb-0.5 text-right text-[0.6875rem] font-medium text-muted">You</p>}
        <div className={`overflow-hidden rounded-2xl ${mine ? "rounded-br-md" : "rounded-bl-md"} ${tone} shadow-[0_1px_1px_rgb(0_0_0/0.04)]`}>
          {image && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={image} alt={m.kind === "card" ? "Product photo" : "Photo"} loading="lazy" className={`block w-full bg-tint ${m.kind === "card" ? "max-h-[320px] object-contain" : "max-h-[340px] object-contain"}`} />
          )}
          {(m.body || m.kind === "card") && (
            <div className="whitespace-pre-wrap break-words px-3 py-2 text-[0.9375rem] leading-relaxed">
              <Rich text={m.body} />
              {typeof m.meta.footer === "string" && <p className="mt-1 text-xs opacity-60">{m.meta.footer}</p>}
            </div>
          )}
          {m.kind === "card" && buttons.length > 0 && (
            <div className="grid divide-y divide-black/10 border-t border-black/10 text-center text-sm font-medium text-[#1a73a8]">
              {buttons.map((b, i) => sim ? (
                <button key={b} type="button" onClick={() => onButton(`${i === 0 ? "buy" : "photos"}:${code}`, b)} className="min-h-10 hover:bg-black/5">{b}</button>
              ) : <span key={b} className="grid min-h-9 place-items-center">{b}</span>)}
            </div>
          )}
        </div>
        {en && <p className="mt-1 rounded-lg bg-mist px-2.5 py-1.5 text-xs leading-relaxed text-muted"><span className="font-semibold">English:</span> {en}</p>}
        <p className={`mt-0.5 flex items-center gap-1.5 text-[0.6875rem] text-muted ${mine ? "justify-end" : ""}`}>
          {clock(m.createdAt)}{mine && !sim && <Ticks status={m.status} />}
          {foreign && !en && <button type="button" onClick={toEnglish} disabled={busy} className="font-medium text-peacock underline underline-offset-2">{busy ? "Translating…" : "Translate"}</button>}
        </p>
      </div>
    </li>
  );
}

// ---------- assistant settings ----------
function BotSettings({ settings, onClose, onSaved }: { settings: Settings; onClose: () => void; onSaved: (s: Settings) => void }) {
  const [mode, setMode] = useState<BotMode>(settings.mode);
  const [nums, setNums] = useState(settings.testNumbers.map((n) => `+${n}`).join("\n"));
  const [err, setErr] = useState("");
  const [busy, start] = useTransition();
  const options: { v: BotMode; t: string; d: string }[] = [
    { v: "off", t: "Off", d: "Messages are saved here. The assistant never replies; you answer every chat." },
    { v: "test", t: "Test numbers only", d: "The assistant replies only to the numbers below. Everyone else waits for you." },
    { v: "on", t: "Live for everyone", d: "The assistant replies to every customer, day and night. You can take over any chat." },
  ];
  function save() {
    start(async () => {
      const list = nums.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
      const r = await saveBot(mode, list).catch(() => ({ error: "Could not save. Check the internet and try again." }));
      if ("error" in r) return setErr(r.error);
      onSaved({ mode, testNumbers: list.map((n) => { const d = n.replace(/\D/g, ""); return d.length === 10 ? "91" + d : d; }) });
      onClose();
    });
  }
  return (
    <div className="fixed inset-0 z-50 grid place-items-end bg-ink/40 sm:place-items-center" role="dialog" aria-modal="true" aria-label="Assistant settings" onClick={onClose}>
      <div className="pop-in w-full max-w-md rounded-t-3xl bg-white p-5 shadow-2xl sm:rounded-3xl sm:p-6" onClick={(e) => e.stopPropagation()}>
        <h2 className="display text-2xl">Who the assistant answers</h2>
        <p className="mt-1 text-sm text-muted">Every message is always saved in this inbox, whichever you choose.</p>
        <div className="mt-4 grid gap-2">
          {options.map((o) => (
            <label key={o.v} className={`flex cursor-pointer gap-3 rounded-xl border p-3.5 transition ${mode === o.v ? "border-peacock bg-tint/60" : "border-line hover:border-peacock/50"}`}>
              <input type="radio" name="mode" checked={mode === o.v} onChange={() => { setMode(o.v); setErr(""); }} className="mt-1 h-4 w-4 accent-[#0f4443]" />
              <span><span className="block text-sm font-semibold">{o.t}</span><span className="block text-xs leading-relaxed text-muted">{o.d}</span></span>
            </label>
          ))}
        </div>
        {mode === "test" && (
          <label className="mt-4 block">
            <span className="field-label">Test numbers, one per line</span>
            <textarea value={nums} onChange={(e) => setNums(e.target.value)} rows={3} className="field font-mono text-sm" placeholder={"+91 98765 43210"} />
            <span className="mt-1 block text-xs text-muted">Use the WhatsApp number with country code. Start with your own.</span>
          </label>
        )}
        {mode === "on" && settings.mode !== "on" && (
          <p className="mt-4 rounded-xl bg-marigold/15 px-3.5 py-2.5 text-sm text-amber">From the moment you save, the assistant will reply to every customer who writes in.</p>
        )}
        {err && <p role="alert" className="mt-3 text-sm font-medium text-rose">{err}</p>}
        <div className="mt-5 flex gap-2">
          <button type="button" onClick={save} disabled={busy} className="btn btn-primary flex-1">{busy ? "Saving…" : "Save"}</button>
          <button type="button" onClick={onClose} disabled={busy} className="btn btn-ghost flex-1">Cancel</button>
        </div>
      </div>
    </div>
  );
}

// ---------- the inbox ----------
export function Inbox({ initial }: { initial: Data }) {
  const [data, setData] = useState<Data>(initial);
  const [open, setOpen] = useState<string>("");
  const [filter, setFilter] = useState<"all" | "needs" | "mine">("all");
  const [draft, setDraft] = useState("");
  const [msg, setMsg] = useState("");
  const [showSettings, setShowSettings] = useState(false);
  const [pending, start] = useTransition();
  const openRef = useRef(open);
  openRef.current = open;
  const endRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async (id = openRef.current) => {
    try {
      const res = await fetch(`/api/admin/inbox${id ? `?c=${encodeURIComponent(id)}` : ""}`, { cache: "no-store" });
      const json = (await res.json()) as Data;
      if (!res.ok) return setMsg(json.error || "Could not load the inbox.");
      // Ignore an answer for a chat the owner has already left.
      if ((json.open || "") === openRef.current) setData(json);
      else setData((d) => ({ ...d, conversations: json.conversations, settings: json.settings }));
    } catch { /* offline for a moment: the next tick tries again */ }
  }, []);

  // New messages appear on their own: ask again every few seconds while the page is in view.
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === "visible") load(); }, 3000);
    return () => clearInterval(t);
  }, [load]);

  const convo = data.conversations.find((c) => c.id === open) ?? null;
  const messages = data.open === open ? data.messages : [];
  const count = messages.length;
  useEffect(() => { endRef.current?.scrollIntoView({ block: "end" }); }, [count, open]);
  // A chat that is open on screen counts as read.
  const openUnread = convo?.unread ?? 0;
  useEffect(() => {
    if (!open || !openUnread) return;
    setData((d) => ({ ...d, conversations: d.conversations.map((c) => (c.id === open ? { ...c, unread: 0 } : c)) }));
    markRead(open).catch(() => {});
  }, [open, openUnread]);

  function choose(id: string) {
    setOpen(id); setDraft(""); setMsg("");
    setData((d) => ({ ...d, messages: d.open === id ? d.messages : [], conversations: d.conversations.map((c) => (c.id === id ? { ...c, unread: 0 } : c)) }));
    openRef.current = id;
    load(id);
    markRead(id).catch(() => {});
  }
  const run = (fn: () => Promise<{ ok: true } | { error: string }>) => start(async () => {
    setMsg("");
    const r = await fn().catch(() => ({ error: "That did not work. Check the internet and try again." }));
    if ("error" in r) setMsg(r.error);
    await load();
  });

  const sim = convo ? isSim(convo) : false;
  function send() {
    const text = draft.trim();
    if (!text || !convo) return;
    setDraft("");
    if (sim) run(async () => { const r = await simSend({ text }); return "error" in r ? r : { ok: true as const }; });
    else run(() => ownerReply(convo.id, text));
  }
  function tapButton(id: string, label: string) {
    run(async () => { const r = await simSend({ buttonId: id, buttonTitle: label }); return "error" in r ? r : { ok: true as const }; });
  }
  function openTest() {
    start(async () => {
      const existing = data.conversations.find(isSim);
      if (existing) return choose(existing.id);
      const r = await simReset().catch(() => ({ error: "Could not open the test chat." }));
      if ("error" in r) return setMsg(r.error);
      await load(r.id);
      choose(r.id);
    });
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
        run(async () => { const r = await simSend({ dataUrl, text: draft.trim() }); setDraft(""); return "error" in r ? r : { ok: true as const }; });
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  }

  const real = data.conversations.filter((c) => !isSim(c));
  const needs = real.filter((c) => c.needsOwner || (c.status === "human" && c.unread > 0));
  const list = useMemo(() => {
    const base = filter === "needs" ? needs : filter === "mine" ? real.filter((c) => c.status === "human") : data.conversations;
    return base;
  }, [filter, needs, real, data.conversations]);

  const mode = modeText[data.settings.mode];
  const windowOpen = convo?.lastInboundAt ? Date.now() - new Date(convo.lastInboundAt).getTime() < DAY : false;
  const last = messages.filter((m) => m.kind !== "note").at(-1);
  const typing = Boolean(convo && convo.status === "ai" && last?.direction === "in" && Date.now() - new Date(last.createdAt).getTime() < 90_000
    && (sim || data.settings.mode === "on" || (data.settings.mode === "test" && data.settings.testNumbers.includes(convo.phone))));
  const setupMissing = data.setup.missing.length > 0 || !data.setup.ai;

  let lastDay = "";
  return (
    <div className="flex h-[calc(100dvh-9.75rem)] min-h-[420px] flex-col lg:h-[calc(100dvh-5rem)]">
      <header className={`flex flex-wrap items-end justify-between gap-3 pb-4 ${open ? "max-lg:hidden" : ""}`}>
        <div>
          <p className="label text-amber">WhatsApp</p>
          <h1 className="display mt-1 text-[1.9rem] leading-tight sm:text-[2.15rem]">Inbox</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => setShowSettings(true)} className={`inline-flex min-h-10 items-center gap-2 rounded-full px-3.5 text-sm font-semibold ${mode.tone}`}>
            <span className={`h-2 w-2 rounded-full ${mode.dot}`} />{mode.label}
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><path d="M6 9l6 6 6-6" /></svg>
          </button>
          <button type="button" onClick={openTest} disabled={pending} className="btn btn-ghost !min-h-10 !px-4 !py-1.5 text-sm">Try the assistant</button>
        </div>
      </header>

      {setupMissing && !open && (
        <div className="mb-4 rounded-2xl border border-marigold/50 bg-marigold/10 px-4 py-3 text-sm">
          <p className="font-semibold">Finish connecting WhatsApp</p>
          <p className="mt-0.5 text-muted">
            {data.setup.missing.length > 0 && <>Add {data.setup.missing.length === 1 ? "this value" : "these values"} in Netlify, then redeploy: <span className="font-mono text-xs text-ink">{data.setup.missing.join(", ")}</span>. </>}
            {!data.setup.ai && <>The AI key (ANTHROPIC_API_KEY) is missing, so the assistant cannot reply. </>}
            You can still try the assistant in the test chat.
          </p>
        </div>
      )}

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] overflow-hidden rounded-2xl border border-line/70 bg-white shadow-[0_1px_2px_rgb(0_0_0/0.03)] lg:grid-cols-[340px_minmax(0,1fr)]">
        {/* chat list */}
        <section className={`flex min-h-0 min-w-0 flex-col border-line lg:border-r ${open ? "max-lg:hidden" : ""}`} aria-label="Chats">
          <div className="flex gap-1.5 border-b border-line p-2.5">
            {([["all", "All", data.conversations.length], ["needs", "Needs you", needs.length], ["mine", "Yours", real.filter((c) => c.status === "human").length]] as const).map(([k, l, n]) => (
              <button key={k} type="button" onClick={() => setFilter(k)} aria-pressed={filter === k}
                className={`inline-flex min-h-9 items-center gap-1.5 rounded-full px-3 text-sm font-medium transition ${filter === k ? "bg-ink text-white" : "text-muted hover:bg-mist"}`}>
                {l}{n > 0 && <span className={`rounded-full px-1.5 text-xs ${k === "needs" && filter !== k ? "bg-marigold font-semibold text-ink" : "opacity-70"}`}>{n}</span>}
              </button>
            ))}
          </div>
          <ul className="min-h-0 flex-1 overflow-y-auto">
            {list.length === 0 && (
              <li className="grid place-items-center px-6 py-14 text-center">
                <span className="grid h-12 w-12 place-items-center rounded-full bg-tint text-peacock">
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M20 12a8 8 0 0 1-11.8 7L4 20l1.1-4A8 8 0 1 1 20 12z" /></svg>
                </span>
                <p className="display mt-4 text-xl">{filter === "all" ? "No chats yet" : "Nothing here"}</p>
                <p className="mt-1 max-w-[16rem] text-sm text-muted">{filter === "all" ? "When a customer writes to your WhatsApp number, the chat appears here." : filter === "needs" ? "No chat is waiting for you right now." : "You have not taken over any chat."}</p>
              </li>
            )}
            {list.map((c) => (
              <li key={c.id}>
                <button type="button" onClick={() => choose(c.id)} aria-current={open === c.id ? "true" : undefined}
                  className={`flex w-full items-center gap-3 border-b border-line/60 px-3.5 py-3 text-left transition ${open === c.id ? "bg-tint/70" : "hover:bg-mist"}`}>
                  <Avatar c={c} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline justify-between gap-2">
                      <span className={`truncate text-[0.9375rem] ${c.unread ? "font-semibold" : "font-medium"}`}>{title(c)}</span>
                      <span className={`shrink-0 text-xs ${c.unread ? "font-semibold text-peacock" : "text-muted"}`}>{when(c.lastMessageAt)}</span>
                    </span>
                    <span className="mt-0.5 flex items-center justify-between gap-2">
                      <span className={`truncate text-sm ${c.unread ? "text-ink" : "text-muted"}`}>{c.lastPreview || (isSim(c) ? "Talk to the assistant as a customer" : "New chat")}</span>
                      {c.unread > 0 && <span className="grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-peacock px-1.5 text-[0.6875rem] font-semibold text-white">{c.unread}</span>}
                    </span>
                    {(c.needsOwner || c.status === "human") && !isSim(c) && (
                      <span className="mt-1.5 flex flex-wrap gap-1.5">
                        {c.needsOwner && <span className="rounded-full bg-marigold px-2 py-px text-[0.6875rem] font-semibold text-ink">Needs you</span>}
                        {c.status === "human" && <span className="rounded-full bg-peacock/10 px-2 py-px text-[0.6875rem] font-semibold text-peacock">You are replying</span>}
                      </span>
                    )}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>

        {/* thread */}
        <section className={`flex min-h-0 min-w-0 flex-col ${open ? "max-lg:fixed max-lg:inset-0 max-lg:z-50 max-lg:bg-white max-lg:pb-[env(safe-area-inset-bottom)]" : "max-lg:hidden"}`} aria-label="Conversation">
          {!convo ? (
            <div className="grid flex-1 place-items-center bg-mist/60 px-6 text-center">
              <div>
                <p className="display text-2xl">Pick a chat</p>
                <p className="mt-1 max-w-xs text-sm text-muted">You will see everything the customer and the assistant said, and you can step in at any moment.</p>
              </div>
            </div>
          ) : (
            <>
              <div className="flex items-center gap-3 border-b border-line px-3 py-2.5 sm:px-4">
                <button type="button" onClick={() => { setOpen(""); openRef.current = ""; }} aria-label="Back to chats" className="grid h-10 w-10 shrink-0 place-items-center rounded-full hover:bg-mist lg:hidden">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M15 5l-7 7 7 7" /></svg>
                </button>
                <Avatar c={convo} size={40} />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold">{title(convo)}</p>
                  <p className="truncate text-xs text-muted">
                    {sim ? "Nothing here is sent to WhatsApp" : <a href={`https://wa.me/${convo.phone}`} target="_blank" rel="noopener noreferrer" className="hover:underline">{prettyPhone(convo.phone)}</a>}
                    {!sim && <> · {convo.status === "human" ? "You are replying" : "Assistant is replying"}</>}
                  </p>
                </div>
                {sim ? (
                  <button type="button" disabled={pending} onClick={() => run(async () => { const r = await simReset(); return "error" in r ? r : { ok: true as const }; })} className="btn btn-ghost !min-h-9 !px-3 !py-1 text-xs">Start again</button>
                ) : convo.status === "human" ? (
                  <button type="button" disabled={pending} onClick={() => run(() => handBack(convo.id))} className="btn btn-ghost !min-h-9 !px-3 !py-1 text-xs">Hand back to assistant</button>
                ) : (
                  <button type="button" disabled={pending} onClick={() => run(() => takeOver(convo.id))} className="btn btn-primary !min-h-9 !px-3.5 !py-1 text-xs">Take over</button>
                )}
              </div>

              {convo.needsOwner && !sim && (
                <div className="flex items-start gap-3 border-b border-marigold/40 bg-marigold/15 px-4 py-2.5 text-sm">
                  <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-marigold" />
                  <p className="min-w-0 flex-1 leading-relaxed"><span className="font-semibold">Needs you:</span> {convo.needsOwner}</p>
                  <button type="button" disabled={pending} onClick={() => run(() => clearNeed(convo.id))} className="shrink-0 font-semibold text-peacock underline underline-offset-4">Done</button>
                </div>
              )}

              <div className="min-h-0 flex-1 overflow-y-auto bg-[#efeae2] px-3 py-4 sm:px-5" style={{ backgroundImage: "radial-gradient(rgb(15 68 67 / 0.045) 1px, transparent 1px)", backgroundSize: "18px 18px" }}>
                {messages.length === 0 && (
                  <p className="mx-auto mt-10 max-w-xs rounded-xl bg-white/80 px-4 py-3 text-center text-sm text-muted">
                    {sim ? "Write as a customer would: “Hi”, “show me a red saree under 8000”, “too expensive”. In any language." : "Loading messages…"}
                  </p>
                )}
                <ul className="space-y-2">
                  {messages.map((m) => {
                    const d = dayLabel(m.createdAt);
                    const sep = d !== lastDay;
                    lastDay = d;
                    return (
                      <div key={m.id} className="contents">
                        {sep && <li className="py-1 text-center"><span className="rounded-full bg-white/85 px-3 py-1 text-[0.6875rem] font-medium text-muted shadow-sm">{d}</span></li>}
                        <Bubble m={m} convoId={convo.id} sim={sim} onButton={tapButton} />
                      </div>
                    );
                  })}
                  {typing && (
                    <li className="flex justify-end">
                      <span className="inline-flex items-center gap-1 rounded-2xl rounded-br-md bg-[#dcefe3] px-3.5 py-2.5" aria-label="Assistant is typing">
                        {[0, 1, 2].map((i) => <span key={i} className="h-1.5 w-1.5 animate-bounce rounded-full bg-peacock/60" style={{ animationDelay: `${i * 140}ms` }} />)}
                      </span>
                    </li>
                  )}
                </ul>
                <div ref={endRef} />
              </div>

              <div className="border-t border-line bg-white p-2.5 sm:p-3">
                {msg && <p role="alert" className="mb-2 rounded-lg bg-rose/10 px-3 py-2 text-sm font-medium text-rose">{msg}</p>}
                {!sim && !windowOpen ? (
                  <p className="rounded-xl bg-mist px-3.5 py-3 text-sm text-muted">
                    The customer last wrote more than 24 hours ago. WhatsApp only allows free replies within 24 hours; after that an approved template is needed.
                  </p>
                ) : (
                  <form onSubmit={(e) => { e.preventDefault(); send(); }} className="flex items-end gap-2">
                    {sim && (
                      <>
                        <button type="button" onClick={() => fileRef.current?.click()} aria-label="Send a photo as the customer" className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-muted hover:bg-mist">
                          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden><rect x="3" y="5" width="18" height="14" rx="2.5" /><circle cx="9" cy="10.5" r="1.6" /><path d="M21 16l-5-5-8 8" /></svg>
                        </button>
                        <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => { attach(e.target.files?.[0]); e.target.value = ""; }} />
                      </>
                    )}
                    <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={1} maxLength={4000}
                      onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }}
                      placeholder={sim ? "Type as a customer…" : convo.status === "ai" ? "Reply yourself (this takes over from the assistant)" : "Write a reply"}
                      className="field max-h-32 min-h-11 flex-1 resize-none !rounded-3xl !py-2.5" aria-label="Message" />
                    <button type="submit" disabled={pending || !draft.trim()} aria-label="Send" className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-peacock text-white transition disabled:opacity-40">
                      <svg width="19" height="19" viewBox="0 0 24 24" fill="currentColor" aria-hidden><path d="M3.4 20.4l17.8-8.1a.35.35 0 0 0 0-.64L3.4 3.6a.35.35 0 0 0-.48.42L5.3 11.1l8.2.9-8.2.9-2.38 7.08a.35.35 0 0 0 .48.42z" /></svg>
                    </button>
                  </form>
                )}
              </div>
            </>
          )}
        </section>
      </div>

      {showSettings && <BotSettings settings={data.settings} onClose={() => setShowSettings(false)} onSaved={(s) => setData((d) => ({ ...d, settings: s }))} />}
    </div>
  );
}
