"use client";
// Shown when an admin page breaks. The usual cause is a tab left open while a new version of the site went live:
// its buttons call code that no longer exists. A fresh load fixes that, so do it once without asking.
import { useEffect, useState } from "react";

const KEY = "zl-admin-reloaded";

export default function AdminError({ error }: { error: Error; reset: () => void }) {
  const [refreshing, setRefreshing] = useState(true);
  useEffect(() => {
    console.error("Admin page failed:", error);
    let last = 0;
    try {
      last = Number(sessionStorage.getItem(KEY) || 0);
      sessionStorage.setItem(KEY, String(Date.now()));
    } catch {
      last = Date.now(); // no storage: never risk reloading in a circle
    }
    if (Date.now() - last > 60_000) window.location.reload();
    else setRefreshing(false);
  }, [error]);

  return (
    <main className="grid min-h-screen place-items-center bg-[#f5f4ef] px-5">
      <div role="status" className="max-w-md rounded-2xl bg-white p-7 text-center ring-1 ring-line">
        <h1 className="display text-2xl">{refreshing ? "Refreshing the studio" : "The studio could not load"}</h1>
        <p className="mt-3 text-sm text-muted">
          {refreshing
            ? "Getting the latest version. If you had just pressed a button, please press it again."
            : "Your pieces are safe. Check your internet and try again. If it keeps happening, check that the Supabase project is running."}
        </p>
        {!refreshing && <button type="button" onClick={() => window.location.reload()} className="btn btn-primary mt-6">Try again</button>}
      </div>
    </main>
  );
}
