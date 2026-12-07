"use client";
// One tap to give older pieces their selling details, so the WhatsApp assistant can pitch them properly.
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";

export function FillDetails({ codes }: { codes: string[] }) {
  const router = useRouter();
  const [done, setDone] = useState(0);
  const [failed, setFailed] = useState(0);
  const [running, setRunning] = useState(false);
  const [finished, setFinished] = useState(false);
  const stop = useRef(false);
  if (!codes.length && !finished) return null;

  async function run() {
    setRunning(true); setDone(0); setFailed(0); stop.current = false;
    const queue = [...codes];
    // Two at a time: quick, without flooding the AI service.
    await Promise.all([0, 1].map(async () => {
      for (let code = queue.shift(); code && !stop.current; code = queue.shift()) {
        try {
          const res = await fetch("/api/admin/fill-details", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }) });
          if (res.ok) setDone((n) => n + 1); else setFailed((n) => n + 1);
        } catch { setFailed((n) => n + 1); }
      }
    }));
    setRunning(false); setFinished(true);
    router.refresh();
  }

  const total = codes.length;
  return (
    <div className="rounded-2xl border border-line/70 bg-white p-4 shadow-[0_1px_2px_rgb(0_0_0/0.03)] sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold">
            {finished && !running ? `Selling details added to ${done} ${done === 1 ? "piece" : "pieces"}` : `${total} ${total === 1 ? "piece has" : "pieces have"} no selling details yet`}
          </p>
          <p className="mt-0.5 text-sm text-muted">
            {finished && !running
              ? failed ? `${failed} could not be read. Press the button to try those again.` : "The WhatsApp assistant can now describe them properly. Open any piece to check or change the details."
              : "The WhatsApp assistant uses zari, motif, border and “best for” to pick the right pieces. The AI can fill these in from each photo. Names, prices and descriptions are not touched."}
          </p>
        </div>
        {running ? (
          <button type="button" onClick={() => { stop.current = true; }} className="btn btn-ghost !min-h-10 shrink-0">Stop</button>
        ) : (!finished || failed > 0) && total > 0 ? (
          <button type="button" onClick={run} className="btn btn-primary !min-h-10 shrink-0">{finished ? "Try again" : "Fill in with AI"}</button>
        ) : null}
      </div>
      {running && (
        <div className="mt-3">
          <div className="h-1.5 overflow-hidden rounded-full bg-line">
            <div className="progress-stripes h-full rounded-full bg-peacock transition-[width] duration-500" style={{ width: `${Math.max(4, ((done + failed) / Math.max(1, total)) * 100)}%` }} />
          </div>
          <p className="mt-1.5 text-xs text-muted">{done + failed} of {total} done. Keep this page open.</p>
        </div>
      )}
    </div>
  );
}
