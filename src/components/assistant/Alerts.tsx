"use client";
// Notifications for the sales assistant app: push to the phone (even when the app is closed),
// a soft chime while it is open, and "add to home screen" so it lives beside WhatsApp.
import { useCallback, useEffect, useRef, useState } from "react";

export type AlertLevel = "all" | "important";
type PromptEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
type Status = "unsupported" | "needs-install" | "blocked" | "off" | "on";

const b64ToBytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const store = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};
const deviceName = () => {
  const ua = navigator.userAgent;
  return /iphone|ipad/i.test(ua) ? "iPhone" : /android/i.test(ua) ? "Android phone" : /mac/i.test(ua) ? "Mac" : /windows/i.test(ua) ? "Windows computer" : "Browser";
};

export function useAlerts(pushKey: string) {
  const [status, setStatus] = useState<Status>("off");
  const [level, setLevel] = useState<AlertLevel>("important");
  const [sound, setSoundState] = useState(true);
  const [ios, setIos] = useState(false);
  const [installed, setInstalled] = useState(true);
  const [prompt, setPrompt] = useState<PromptEvent | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const audio = useRef<AudioContext | null>(null);
  const soundRef = useRef(true);

  const refresh = useCallback(async () => {
    const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
    const standalone = window.matchMedia("(display-mode: standalone)").matches || Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
    setIos(isIos); setInstalled(standalone);
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
      // On iPhone, notifications exist only once the app is on the home screen.
      return setStatus(isIos && !standalone ? "needs-install" : "unsupported");
    }
    if (Notification.permission === "denied") return setStatus("blocked");
    const reg = await navigator.serviceWorker.getRegistration("/assistant");
    const sub = await reg?.pushManager.getSubscription();
    setStatus(sub && Notification.permission === "granted" ? "on" : "off");
    // Tell the server again on every open: it may have dropped this phone, or the browser may have renewed it.
    if (sub && Notification.permission === "granted") {
      const json = sub.toJSON();
      fetch("/api/admin/push", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint: sub.endpoint, p256dh: json.keys?.p256dh, auth: json.keys?.auth, level: store.get("zl-assistant-level") === "all" ? "all" : "important", device: deviceName() }) }).catch(() => {});
    }
  }, []);

  useEffect(() => {
    setSoundState(store.get("zl-assistant-sound") !== "0");
    soundRef.current = store.get("zl-assistant-sound") !== "0";
    setLevel(store.get("zl-assistant-level") === "all" ? "all" : "important");
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("/assistant-sw.js", { scope: "/assistant" }).then(refresh).catch(refresh);
    else refresh();
    const onPrompt = (e: Event) => { e.preventDefault(); setPrompt(e as PromptEvent); };
    const onInstalled = () => { setPrompt(null); setInstalled(true); };
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => { window.removeEventListener("beforeinstallprompt", onPrompt); window.removeEventListener("appinstalled", onInstalled); };
  }, [refresh]);

  const post = async (body: Record<string, unknown>) => {
    const res = await fetch("/api/admin/push", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) throw new Error(json.error || "Could not save.");
  };

  const turnOn = useCallback(async (want: AlertLevel) => {
    setBusy(true); setError("");
    try {
      if (!pushKey) throw new Error("Notifications are not set up on the server yet (the two VAPID keys are missing in Netlify).");
      const permission = await Notification.requestPermission();
      if (permission !== "granted") { setStatus(permission === "denied" ? "blocked" : "off"); return; }
      const reg = await navigator.serviceWorker.ready;
      const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(pushKey) }));
      const json = sub.toJSON();
      await post({ endpoint: sub.endpoint, p256dh: json.keys?.p256dh, auth: json.keys?.auth, level: want, device: deviceName() });
      store.set("zl-assistant-level", want);
      setLevel(want); setStatus("on");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not turn notifications on.");
    } finally { setBusy(false); }
  }, [pushKey]);

  const turnOff = useCallback(async () => {
    setBusy(true); setError("");
    try {
      const reg = await navigator.serviceWorker.getRegistration("/assistant");
      const sub = await reg?.pushManager.getSubscription();
      if (sub) { await post({ action: "off", endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe(); }
      setStatus("off");
    } finally { setBusy(false); }
  }, []);

  const test = useCallback(async () => {
    setBusy(true); setError("");
    try {
      const reg = await navigator.serviceWorker.getRegistration("/assistant");
      const sub = await reg?.pushManager.getSubscription();
      if (!sub) throw new Error("Turn notifications on first.");
      await post({ action: "test", endpoint: sub.endpoint });
    } catch (e) {
      setError(e instanceof Error ? e.message : "The test could not be sent.");
    } finally { setBusy(false); }
  }, []);

  const setSound = useCallback((on: boolean) => { setSoundState(on); soundRef.current = on; store.set("zl-assistant-sound", on ? "1" : "0"); }, []);

  /** Two soft notes. `urgent` (needs you, new order) is a little brighter. Silent until the owner has tapped the page once. */
  const chime = useCallback((urgent = false) => {
    if (!soundRef.current) return;
    try {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = (audio.current ??= new Ctx());
      if (ctx.state === "suspended") ctx.resume().catch(() => {});
      const notes = urgent ? [784, 1046.5, 1318.5] : [659.3, 880];
      notes.forEach((f, i) => {
        const o = ctx.createOscillator(), g = ctx.createGain();
        const t = ctx.currentTime + i * 0.13;
        o.type = "sine"; o.frequency.value = f;
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(0.16, t + 0.02);
        g.gain.exponentialRampToValueAtTime(0.001, t + 0.5);
        o.connect(g).connect(ctx.destination);
        o.start(t); o.stop(t + 0.55);
      });
    } catch { /* no sound on this device */ }
  }, []);

  const install = useCallback(async () => {
    if (!prompt) return;
    await prompt.prompt();
    await prompt.userChoice.catch(() => null);
    setPrompt(null);
  }, [prompt]);

  return { status, level, sound, ios, installed, canInstall: Boolean(prompt), busy, error, turnOn, turnOff, test, setSound, chime, install };
}
export type Alerts = ReturnType<typeof useAlerts>;

function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}
      className={`relative h-7 w-12 shrink-0 rounded-full transition ${on ? "bg-[#5b5bd6]" : "bg-[#e4e6ea]"}`}>
      <span className={`absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-all ${on ? "left-[22px]" : "left-0.5"}`} />
    </button>
  );
}

/** The notifications sheet: turn alerts on for this device, choose how much to hear, test it, and add the app to the phone. */
export function AlertsSheet({ a, onClose }: { a: Alerts; onClose: () => void }) {
  const on = a.status === "on";
  const levels: { v: AlertLevel; t: string; d: string }[] = [
    { v: "important", t: "Only when I am needed", d: "A question the assistant cannot answer, a new order, or a message in a chat nobody else will answer." },
    { v: "all", t: "Every customer message", d: "Also buzz for chats the assistant is answering on its own." },
  ];
  return (
    <div className="fixed inset-0 z-[70] grid place-items-end bg-[#16171d]/30 sm:place-items-center" role="dialog" aria-modal="true" aria-label="Notifications" onClick={onClose}>
      <div className="pop-in max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-[20px] bg-white p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] text-[#16171d] shadow-[0_24px_64px_rgb(22_23_29/0.18)] sm:rounded-[20px] sm:p-6" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold">Notifications</h2>
            <p className="mt-1 text-sm leading-relaxed text-[#878c96]">Your phone buzzes the moment a customer needs you, even when this app is closed.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="grid h-10 w-10 shrink-0 place-items-center rounded-[10px] text-[#878c96] hover:bg-[#f1f2f4]">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>

        <div className={`mt-5 flex items-center gap-3.5 rounded-[14px] p-4 ring-1 ${on ? "bg-[#f5f5fe] ring-[#e0defc]" : "bg-[#f7f7f9] ring-[#eceef1]"}`}>
          <span className={`grid h-11 w-11 shrink-0 place-items-center rounded-[12px] ${on ? "bg-[#5b5bd6] text-white" : "bg-white text-[#878c96] ring-1 ring-[#e4e6ea]"}`}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2.5h-15z" /><path d="M10 21h4" /></svg>
          </span>
          <div className="min-w-0 flex-1">
            <p className="font-semibold">{on ? "On for this device" : a.status === "blocked" ? "Blocked in this browser" : a.status === "needs-install" ? "Add the app to your phone first" : a.status === "unsupported" ? "Not available in this browser" : "Off for this device"}</p>
            <p className="text-xs leading-relaxed text-[#878c96]">
              {on ? "Each phone or computer is switched on separately."
                : a.status === "blocked" ? "Open this site's settings in the browser, allow notifications, then come back."
                : a.status === "needs-install" ? "On iPhone, notifications work once the app is on the home screen. The steps are below."
                : a.status === "unsupported" ? "Use Chrome on Android or a computer, or Safari on iPhone."
                : "Turn on to hear from customers straight away."}
            </p>
          </div>
          {(on || a.status === "off") && <Toggle on={on} label="Notifications on this device" onChange={(v) => (v ? a.turnOn(a.level) : a.turnOff())} />}
        </div>

        {(on || a.status === "off") && (
          <fieldset className="mt-4 grid gap-2" disabled={a.busy}>
            <legend className="mb-2 text-sm font-semibold">What to buzz for</legend>
            {levels.map((l) => (
              <label key={l.v} className={`flex cursor-pointer gap-3 rounded-[12px] border p-3.5 transition ${a.level === l.v ? "border-[#5b5bd6] bg-[#f5f5fe]" : "border-[#e4e6ea] hover:border-[#c9c9f3]"}`}>
                <input type="radio" name="level" checked={a.level === l.v} onChange={() => a.turnOn(l.v)} className="mt-1 h-4 w-4 accent-[#5b5bd6]" />
                <span><span className="block text-sm font-semibold">{l.t}</span><span className="block text-xs leading-relaxed text-[#878c96]">{l.d}</span></span>
              </label>
            ))}
          </fieldset>
        )}

        <div className="mt-4 flex items-center justify-between gap-4 rounded-[12px] border border-[#e4e6ea] p-3.5">
          <span><span className="block text-sm font-semibold">Sound while the app is open</span><span className="block text-xs text-[#878c96]">A soft chime for a new message; a brighter one when you are needed.</span></span>
          <Toggle on={a.sound} label="Sound while the app is open" onChange={(v) => { a.setSound(v); if (v) setTimeout(() => a.chime(), 60); }} />
        </div>

        {a.error && <p role="alert" className="mt-3 rounded-[10px] bg-[#fdecec] px-3.5 py-2.5 text-sm font-medium text-[#c4282d]">{a.error}</p>}
        {on && <button type="button" onClick={a.test} disabled={a.busy} className="mt-4 inline-flex min-h-11 w-full items-center justify-center rounded-[10px] border border-[#e4e6ea] px-5 text-sm font-medium text-[#16171d] transition hover:bg-[#f7f7f9] disabled:opacity-50">{a.busy ? "Sending…" : "Send a test notification"}</button>}

        {!a.installed && (
          <div className="mt-5 rounded-[14px] bg-[#f7f7f9] p-4 text-[#16171d] ring-1 ring-[#eceef1]">
            <div className="flex items-center gap-3">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/assistant/icon-192.png" alt="" width={44} height={44} className="rounded-xl" />
              <div><p className="font-semibold">Put the assistant on your phone</p><p className="text-xs text-[#878c96]">Opens full screen, with its own icon.</p></div>
            </div>
            {a.canInstall ? (
              <button type="button" onClick={a.install} className="mt-3.5 inline-flex min-h-11 w-full items-center justify-center rounded-[10px] bg-[#5b5bd6] px-5 text-sm font-medium text-white hover:bg-[#4c4cc4]">Install the app</button>
            ) : a.ios ? (
              <ol className="mt-3.5 space-y-1.5 text-sm text-[#4a4e57]">
                <li>1. Open this page in Safari.</li>
                <li>2. Tap the Share button, then “Add to Home Screen”.</li>
                <li>3. Open the app from the home screen and turn notifications on here.</li>
              </ol>
            ) : (
              <p className="mt-3.5 text-sm text-[#4a4e57]">In Chrome, open the menu (⋮) and choose “Install app” or “Add to Home screen”.</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
