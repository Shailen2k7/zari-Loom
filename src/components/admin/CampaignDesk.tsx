"use client";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { changeCampaign, checkMessages, newMessage, startCampaign, testMessage } from "@/app/admin/campaign-actions";
import { inr } from "@/lib/format";
import type { BotMode, Campaign, CampaignStats, TemplateKind, WaTemplate } from "@/lib/types";

type Piece = { code: string; name: string; price: number; image: string };
type Group = { group: string; total: number; sendable: number };
type Props = {
  campaigns: (Campaign & { stats: CampaignStats })[]; templates: WaTemplate[]; groups: Group[]; pieces: Piece[];
  bot: { mode: BotMode; testNumbers: string[] }; health: { quality: string; limit: number } | null; connected: boolean;
};
type Result = { ok: true; message: string } | { error: string };

const box = "rounded-2xl border border-line/70 bg-white p-5 shadow-[0_1px_2px_rgb(0_0_0/0.03)] sm:p-6";
const n = (x: number) => x.toLocaleString("en-IN");
/** Meta's India marketing price (₹0.8631) plus 18% GST. An estimate: Meta's own bill is what counts. */
const PER_MESSAGE = 0.8631 * 1.18;

function Note({ r }: { r: Result | null }) {
  if (!r) return null;
  const bad = "error" in r;
  return <p role={bad ? "alert" : "status"} className={`mt-3 rounded-lg px-3 py-2 text-sm ${bad ? "bg-rose/10 text-rose" : "bg-tint text-peacock"}`}>{bad ? r.error : r.message}</p>;
}
const Pill = ({ tone, children }: { tone: "good" | "wait" | "bad" | "off"; children: React.ReactNode }) => (
  <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold ${{ good: "bg-tint text-peacock", wait: "bg-marigold/20 text-amber", bad: "bg-rose/15 text-rose", off: "bg-line text-ink" }[tone]}`}>{children}</span>
);

export function CampaignDesk(p: Props) {
  const [tab, setTab] = useState<"people" | "messages" | "send">(p.campaigns.length ? "send" : p.templates.length ? "messages" : "people");
  const everyone = p.groups.find((g) => !g.group) ?? { total: 0, sendable: 0 };
  return (
    <>
      <p className="mt-2 max-w-2xl text-sm text-muted">Add your customers, write a message, and send it once Meta approves. Replies come to your Assistant.</p>
      {!p.connected && <p className="mt-4 max-w-2xl rounded-xl border border-marigold/50 bg-marigold/10 px-4 py-3 text-sm">WhatsApp is not connected here, so messages cannot be approved or sent.</p>}
      {p.connected && p.bot.mode !== "on" && <p className="mt-4 max-w-2xl rounded-xl border border-marigold/50 bg-marigold/10 px-4 py-3 text-sm">Your Assistant is not answering everyone right now. Set it to Live before you send, or replies will wait for you.</p>}
      <div className="mt-5 flex flex-wrap gap-x-8 gap-y-2 text-sm">
        <span><strong className="font-semibold">{n(everyone.sendable)}</strong> <span className="text-muted">of {n(everyone.total)} people can be messaged</span></span>
        {p.health && p.health.limit > 0 && <span><strong className="font-semibold">{n(p.health.limit)}</strong> <span className="text-muted">people a day allowed by Meta</span></span>}
        {p.health && p.health.quality !== "UNKNOWN" && <span><span className="text-muted">Number quality:</span> <strong className="font-semibold">{{ GREEN: "Good", YELLOW: "Medium, be careful", RED: "Low, stop sending" }[p.health.quality] ?? p.health.quality}</strong></span>}
      </div>
      <div className="mt-6 flex gap-1 border-b border-line" role="tablist">
        {([["people", "1. People"], ["messages", "2. Messages"], ["send", "3. Send"]] as const).map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
            className={`-mb-px min-h-11 border-b-2 px-4 text-[0.9375rem] transition ${tab === k ? "border-peacock font-semibold text-peacock" : "border-transparent text-muted hover:text-ink"}`}>{l}</button>
        ))}
      </div>
      <div className="mt-6">
        {tab === "people" && <People groups={p.groups} />}
        {tab === "messages" && <Messages templates={p.templates} pieces={p.pieces} testNumber={p.bot.testNumbers[0]} connected={p.connected} />}
        {tab === "send" && <Send {...p} />}
      </div>
    </>
  );
}

// ---------- 1. People ----------
type Summary = { numbers: number; names: number; abroad: number; duplicates: number };
function People({ groups }: { groups: Group[] }) {
  const router = useRouter(), input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null), [found, setFound] = useState<Summary | null>(null);
  const [group, setGroup] = useState("Past customers"), [agreed, setAgreed] = useState(false), [how, setHow] = useState("");
  const [busy, setBusy] = useState(false), [note, setNote] = useState<Result | null>(null);

  async function call(f: File, save: boolean) {
    setBusy(true); setNote(null);
    const form = new FormData();
    form.set("file", f);
    if (save) { form.set("save", "1"); form.set("group", group); form.set("how", how); if (agreed) form.set("agreed", "1"); }
    try {
      const res = await fetch("/api/admin/import-contacts", { method: "POST", body: form });
      const j = await res.json();
      if (!res.ok) { setNote({ error: j.error || "Something went wrong." }); return; }
      if (!save) { setFound(j); return; }
      setNote({ ok: true, message: `Saved. ${n(j.added)} new, ${n(j.updated)} already on your list.${j.stopped ? ` ${n(j.stopped)} wrote STOP earlier and stay off.` : ""}` });
      setFile(null); setFound(null); setAgreed(false); setHow("");
      router.refresh();
    } catch {
      setNote({ error: "No connection. Please try again." });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="grid items-start gap-6 xl:grid-cols-2">
      <section className={box}>
        <h2 className="display text-[1.3rem]">Add customers from a file</h2>
        <p className="mt-1 text-sm text-muted">Excel or CSV. The number column is found for you. Duplicates are removed.</p>
        <input ref={input} type="file" accept=".xlsx,.csv" className="sr-only" aria-label="Contact file"
          onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) { setFile(f); setFound(null); void call(f, false); } }} />
        <button type="button" className={`btn mt-4 ${found ? "btn-ghost" : "btn-primary"}`} disabled={busy} onClick={() => input.current?.click()}>{busy && !found ? "Reading…" : found ? "Choose another file" : "Choose file"}</button>
        {file && found && (
          <div className="mt-5 space-y-4 border-t border-line pt-5">
            <p className="text-sm"><strong className="text-base font-semibold">{n(found.numbers)} Indian mobile numbers</strong> in {file.name}.
              {found.names === 0 && " No names in this file."}{found.duplicates > 0 && ` ${n(found.duplicates)} repeats removed.`}{found.abroad > 0 && ` ${n(found.abroad)} numbers from other countries left out, because you deliver in India only.`}</p>
            <label className="block"><span className="field-label">List name</span><input className="field" value={group} maxLength={40} onChange={(e) => setGroup(e.target.value)} /></label>
            <label className="flex cursor-pointer gap-3 rounded-xl bg-mist p-4 text-sm">
              <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-0.5 h-5 w-5 shrink-0 accent-[#0f4443]" />
              <span><strong className="font-semibold">These customers agreed to get offers from us on WhatsApp.</strong><span className="mt-1 block text-muted">Buying from you once does not count as agreeing. If you leave this off, the list is saved but cannot be messaged.</span></span>
            </label>
            {agreed && <label className="block"><span className="field-label">How did they agree?</span><input className="field" value={how} maxLength={200} placeholder="For example: ticked a box on the bill form" onChange={(e) => setHow(e.target.value)} /><span className="mt-1 block text-xs text-muted">Saved with every person as your consent record.</span></label>}
            <button type="button" className="btn btn-primary" disabled={busy || !group.trim() || (agreed && how.trim().length < 5)} onClick={() => call(file, true)}>{busy ? "Saving…" : `Save ${n(found.numbers)} customers`}</button>
          </div>
        )}
        <Note r={note} />
      </section>
      <section className={box}>
        <h2 className="display text-[1.3rem]">Your lists</h2>
        {groups.every((g) => !g.total) ? <p className="mt-3 text-sm text-muted">No customers yet.</p> : (
          <ul className="mt-3 divide-y divide-line text-sm">
            {groups.map((g) => (
              <li key={g.group} className="flex min-h-12 items-center justify-between gap-3 py-2">
                <span className="font-medium">{g.group || "Everyone"}</span>
                <span className="text-right text-muted">{n(g.total)} people · <span className={g.sendable ? "font-semibold text-peacock" : ""}>{n(g.sendable)} can be messaged</span></span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

// ---------- 2. Messages ----------
const KINDS: { k: TemplateKind; t: string; d: string; body: string }[] = [
  { k: "catalogue", t: "Catalogue", d: "2 to 10 pieces to swipe through", body: "Namaste! Fresh Banarasi pieces have just arrived from Varanasi. Swipe to see them, and tap Buy this on the one you love." },
  { k: "photo", t: "One piece", d: "A large photo with a Buy button", body: "Namaste! This piece has just arrived from Varanasi, and we thought of you. Would you like to see more photos?" },
  { k: "text", t: "Words only", d: "A festival wish or shop news", body: "Namaste from Zari & Loom! Our new Banarasi collection is ready. Tell us the occasion and your budget, and we will show you the best pieces." },
];
const STATUS: Record<string, { tone: "good" | "wait" | "bad"; t: string }> = {
  APPROVED: { tone: "good", t: "Approved" }, PENDING: { tone: "wait", t: "Waiting for Meta" }, IN_APPEAL: { tone: "wait", t: "Appeal in review" },
  REJECTED: { tone: "bad", t: "Rejected" }, PAUSED: { tone: "bad", t: "Paused by Meta" }, DISABLED: { tone: "bad", t: "Stopped by Meta" },
};

function Messages({ templates, pieces, testNumber, connected }: { templates: WaTemplate[]; pieces: Piece[]; testNumber?: string; connected: boolean }) {
  const [kind, setKind] = useState<TemplateKind>("catalogue"), [title, setTitle] = useState("");
  const [body, setBody] = useState(KINDS[0].body), [codes, setCodes] = useState<string[]>([]);
  const [busy, go] = useTransition(), [note, setNote] = useState<Result | null>(null), [listNote, setListNote] = useState<Result | null>(null);
  const [find, setFind] = useState("");
  const words = find.toLowerCase().split(/\s+/).filter(Boolean);
  const listed = pieces.filter((p) => words.every((w) => `${p.code} ${p.name}`.toLowerCase().includes(w)));
  const max = kind === "catalogue" ? 10 : 1;
  const chosen = codes.flatMap((c) => pieces.find((p) => p.code === c) ?? []);

  const pick = (k: TemplateKind) => {
    if (KINDS.some((x) => x.body === body)) setBody(KINDS.find((x) => x.k === k)!.body); // keep words the owner wrote
    setKind(k);
    if (k !== "catalogue") setCodes((c) => c.slice(0, 1));
  };
  const toggle = (c: string) => setCodes((v) => v.includes(c) ? v.filter((x) => x !== c) : max === 1 ? [c] : v.length < max ? [...v, c] : v);
  const ready = title.trim() && body.trim().length >= 20 && (kind === "text" || (kind === "photo" ? codes.length === 1 : codes.length >= 2));

  return (
    <div className="space-y-6">
      <section className={`${box} grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_320px]`}>
        <div className="min-w-0">
          <h2 className="display text-[1.3rem]">Write a message</h2>
          <div className="mt-4 grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Type of message">
            {KINDS.map((x) => (
              <button key={x.k} type="button" role="radio" aria-checked={kind === x.k} onClick={() => pick(x.k)}
                className={`rounded-xl border p-3 text-left text-sm transition ${kind === x.k ? "border-peacock bg-tint" : "border-line hover:border-peacock/40"}`}>
                <span className="block font-semibold">{x.t}</span><span className="text-muted">{x.d}</span>
              </button>
            ))}
          </div>
          <label className="mt-5 block"><span className="field-label">Name (only you see this)</span><input className="field" value={title} maxLength={60} placeholder="For example: January new arrivals" onChange={(e) => setTitle(e.target.value)} /></label>
          <label className="mt-4 block"><span className="field-label">Message</span><textarea className="field" rows={5} maxLength={900} value={body} onChange={(e) => setBody(e.target.value)} /></label>
          {kind !== "text" && (
            <fieldset className="mt-4 min-w-0">
              <legend className="field-label">{kind === "catalogue" ? `Choose 2 to 10 pieces (${codes.length} chosen)` : "Choose one piece"}</legend>
              {pieces.length === 0 ? <p className="text-sm text-muted">No live pieces with photos yet.</p> : (<>
                <input type="search" className="field mb-2" value={find} placeholder="Search name or code" aria-label="Search pieces" onChange={(e) => setFind(e.target.value)} />
                {listed.length === 0 && <p className="text-sm text-muted">No piece matches that.</p>}
                <div className="mt-1 grid max-h-[380px] grid-cols-3 gap-2 overflow-y-auto p-1 sm:grid-cols-5">
                  {listed.map((p) => {
                    const at = codes.indexOf(p.code);
                    return (
                      <button key={p.code} type="button" aria-pressed={at >= 0} onClick={() => toggle(p.code)} className={`relative overflow-hidden rounded-xl border text-left text-xs ${at >= 0 ? "border-peacock ring-2 ring-peacock" : "border-line"}`}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={p.image} alt="" loading="lazy" className="aspect-[3/4] w-full bg-mist object-contain" />
                        <span className="block p-2"><span className="line-clamp-2 font-medium">{p.name}</span><span className="text-muted">{inr(p.price)}</span></span>
                        {at >= 0 && <span className="absolute right-1.5 top-1.5 grid h-6 w-6 place-items-center rounded-full bg-peacock text-xs font-semibold text-cream">{kind === "catalogue" ? at + 1 : "✓"}</span>}
                      </button>
                    );
                  })}
                </div>
              </>)}
            </fieldset>
          )}
          <button type="button" className="btn btn-primary mt-5" disabled={busy || !ready || !connected}
            onClick={() => go(async () => { const r = await newMessage({ title, kind, body, codes }); setNote(r); if ("ok" in r) { setTitle(""); setCodes([]); } })}>{busy ? "Sending to Meta…" : "Send to Meta for approval"}</button>
          <Note r={note} />
        </div>
        <Preview kind={kind} body={body} pieces={chosen} />
      </section>

      <section className={box}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="display text-[1.3rem]">Your messages</h2>
          {templates.length > 0 && <button type="button" className="btn btn-ghost" disabled={busy || !connected} onClick={() => go(async () => setListNote(await checkMessages()))}>Check approval</button>}
        </div>
        {templates.length === 0 ? <p className="mt-3 text-sm text-muted">Messages you send to Meta appear here with their approval.</p> : (
          <ul className="mt-3 divide-y divide-line text-sm">
            {templates.map((t) => {
              const s = STATUS[t.status] ?? { tone: "wait" as const, t: t.status.toLowerCase().replace(/_/g, " ") };
              return (
                <li key={t.name} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div className="min-w-0 flex-1 basis-60"><p className="font-semibold">{t.title}</p><p className="line-clamp-2 text-muted">{t.body}</p>
                    {t.pieces.length > 0 && <p className="text-muted">Pieces {t.pieces.map((x) => x.code).join(", ")}</p>}
                    {t.reason && <p className="text-rose">Meta&apos;s reason: {t.reason.toLowerCase().replace(/_/g, " ")}</p>}</div>
                  <Pill tone={s.tone}>{s.t}</Pill>
                  {t.status === "APPROVED" && <button type="button" className="btn btn-ghost" disabled={busy} title={testNumber ? `Sends to +${testNumber}` : undefined} onClick={() => go(async () => setListNote(await testMessage(t.name)))}>Send me a test</button>}
                </li>
              );
            })}
          </ul>
        )}
        <Note r={listNote} />
      </section>
    </div>
  );
}

/** Roughly what the customer sees on their phone. */
function Preview({ kind, body, pieces }: { kind: TemplateKind; body: string; pieces: Piece[] }) {
  const buttons = kind === "catalogue" ? ["Buy this", "More photos"] : kind === "photo" ? ["Buy this", "See more pieces", "Stop updates"] : ["Show me pieces", "Stop updates"];
  const card = "overflow-hidden rounded-lg bg-white text-sm shadow-sm";
  const Photo = ({ p }: { p?: Piece }) => p
    // eslint-disable-next-line @next/next/no-img-element
    ? <img src={p.image} alt="" className="aspect-square w-full bg-mist object-contain" />
    : <div className="grid aspect-square w-full place-items-center bg-mist text-xs text-muted">Choose a piece</div>;
  const Buttons = () => <>{buttons.map((b) => <p key={b} className="border-t border-line py-2 text-center font-medium text-[#027eb5]">{b}</p>)}</>;
  return (
    <div aria-label="Preview" className="min-w-0 self-start rounded-2xl bg-[#efeae2] p-4">
      <p className="mb-3 text-center text-xs text-muted">Preview</p>
      <div className={card}>
        {kind === "photo" && <Photo p={pieces[0]} />}
        <div className="p-3"><p className="whitespace-pre-wrap break-words">{body || "Your message"}</p><p className={`mt-2 ${kind === "catalogue" ? "" : "text-xs text-muted"}`}>Reply STOP to stop these messages.</p></div>
        {kind !== "catalogue" && <Buttons />}
      </div>
      {kind === "catalogue" && (
        <div className="mt-2 flex snap-x gap-2 overflow-x-auto pb-1">
          {(pieces.length ? pieces : [undefined, undefined]).map((p, i) => (
            <div key={p?.code ?? i} className={`${card} w-44 shrink-0 snap-start`}><Photo p={p} /><p className="p-3">{p ? <>{p.name}<br />{inr(p.price)}</> : "Name and price"}</p><Buttons /></div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------- 3. Send ----------
function Send({ campaigns, templates, groups, health, connected }: Props) {
  const approved = templates.filter((t) => t.status === "APPROVED");
  const usable = groups.filter((g) => g.sendable > 0);
  const [name, setName] = useState(""), [template, setTemplate] = useState(""), [group, setGroup] = useState("-"), [when, setWhen] = useState("");
  const [limit, setLimit] = useState(health?.limit ? Math.min(200, health.limit) : 200), [sure, setSure] = useState(false);
  const [busy, go] = useTransition(), [note, setNote] = useState<Result | null>(null), [listNote, setListNote] = useState<Result | null>(null);
  const to = usable.find((g) => g.group === group), people = to?.sendable ?? 0;
  const perDay = Math.max(1, Math.min(limit || 1, health?.limit || Infinity)), days = Math.ceil(people / perDay);
  const ready = connected && name.trim() && template && to && limit >= 1;

  return (
    <div className="space-y-6">
      <section className={box}>
        <h2 className="display text-[1.3rem]">New campaign</h2>
        {approved.length === 0 || usable.length === 0 ? (
          <p className="mt-2 text-sm text-muted">{usable.length === 0 ? "First add customers who agreed to messages, under People." : "First get a message approved by Meta, under Messages."}</p>
        ) : (
          <>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <label className="block"><span className="field-label">Campaign name</span><input className="field" value={name} maxLength={60} placeholder="For example: January new arrivals" onChange={(e) => setName(e.target.value)} /></label>
              <label className="block"><span className="field-label">Message</span><select className="field" value={template} onChange={(e) => { setTemplate(e.target.value); setSure(false); }}><option value="">Choose</option>{approved.map((t) => <option key={t.name} value={t.name}>{t.title}</option>)}</select></label>
              <label className="block"><span className="field-label">Send to</span><select className="field" value={group} onChange={(e) => { setGroup(e.target.value); setSure(false); }}><option value="-">Choose</option>{usable.map((g) => <option key={g.group} value={g.group}>{g.group || "Everyone"} ({n(g.sendable)})</option>)}</select></label>
              <label className="block"><span className="field-label">People per day</span><input type="number" className="field" min={1} max={10000} value={limit || ""} onChange={(e) => { setLimit(Number(e.target.value)); setSure(false); }} /></label>
              <label className="block"><span className="field-label">Start (India time, empty means now)</span><input type="datetime-local" className="field" value={when} onChange={(e) => setWhen(e.target.value)} /></label>
            </div>
            {to && <p className="mt-4 rounded-xl bg-mist p-4 text-sm"><strong className="font-semibold">{n(people)} people, about {inr(people * PER_MESSAGE)}</strong> with GST, over {n(days)} {days === 1 ? "day" : "days"}. Messages go out between 10 am and 8 pm. Nobody gets more than 2 campaigns a week.</p>}
            {!sure ? <button type="button" className="btn btn-primary mt-4" disabled={busy || !ready} onClick={() => { setNote(null); setSure(true); }}>Review and start</button> : (
              <div className="mt-4 rounded-xl border border-marigold/60 bg-marigold/10 p-4 text-sm">
                <p>Send “{approved.find((t) => t.name === template)?.title}” to <strong>{n(people)} people</strong>? Meta will charge your WhatsApp account. Messages already sent cannot be taken back.</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button type="button" className="btn btn-primary" disabled={busy || !ready} onClick={() => go(async () => { const r = await startCampaign({ name, template, group, when, dailyLimit: limit }); setNote(r); setSure(false); if ("ok" in r) { setName(""); setTemplate(""); setGroup("-"); setWhen(""); } })}>{busy ? "Starting…" : "Yes, start"}</button>
                  <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setSure(false)}>Not yet</button>
                </div>
              </div>
            )}
          </>
        )}
        <Note r={note} />
      </section>
      <section className={box}>
        <h2 className="display text-[1.3rem]">Campaigns and results</h2>
        <Note r={listNote} />
        {campaigns.length === 0 ? <p className="mt-3 text-sm text-muted">Nothing sent yet.</p> : (
          <ul className="mt-3 divide-y divide-line">
            {campaigns.map((c) => <Row key={c.id} c={c} title={templates.find((t) => t.name === c.template)?.title ?? c.template} busy={busy} act={(to_) => go(async () => setListNote(await changeCampaign(c.id, to_)))} />)}
          </ul>
        )}
      </section>
    </div>
  );
}

function Row({ c, title, busy, act }: { c: Campaign & { stats: CampaignStats }; title: string; busy: boolean; act: (to: "paused" | "running" | "cancelled") => void }) {
  const s = c.stats, later = c.status === "running" && new Date(c.scheduledAt) > new Date();
  const when = new Date(c.scheduledAt).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
  const label = later ? `Starts ${when}` : { running: "Sending", paused: "Paused", done: "Finished", cancelled: "Cancelled" }[c.status];
  const of = (x: number) => s.sent ? ` (${Math.round((x / s.sent) * 100)}%)` : "";
  const cells: [string, string][] = [["Sent", `${n(s.sent)} of ${n(s.total)}`], ["Delivered", n(s.delivered) + of(s.delivered)], ["Read", n(s.read) + of(s.read)], ["Replied", n(s.replied) + of(s.replied)], ["Asked to stop", n(s.stopped)], ["Not sent", n(s.failed + s.skipped)]];
  const open = c.status === "running" || c.status === "paused";
  return (
    <li className="py-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><p className="text-base font-semibold">{c.name}</p><p className="text-muted" suppressHydrationWarning>{title} · {c.group || "Everyone"} · {when}</p></div>
        <span suppressHydrationWarning><Pill tone={c.status === "paused" ? "bad" : later ? "wait" : c.status === "cancelled" ? "off" : "good"}>{label}</Pill></span>
      </div>
      {c.status !== "running" && c.note && <p className="mt-2 text-rose">{c.note}</p>}
      <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-6">{cells.map(([k, v]) => <div key={k}><dt className="text-xs text-muted">{k}</dt><dd className="font-semibold">{v}</dd></div>)}</dl>
      {open && (
        <div className="mt-3 flex gap-2">
          {c.status === "running" ? <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => act("paused")}>Pause</button> : <button type="button" className="btn btn-primary" disabled={busy} onClick={() => act("running")}>Resume</button>}
          <button type="button" className="btn btn-ghost !text-rose" disabled={busy} onClick={() => { if (confirm(`Cancel "${c.name}"? The ${n(s.queued)} people still waiting will not get it.`)) act("cancelled"); }}>Cancel campaign</button>
        </div>
      )}
    </li>
  );
}
