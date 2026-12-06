"use client";
// Shown when an admin page cannot load, most often because the database is unreachable.
export default function AdminError({ reset }: { error: Error; reset: () => void }) {
  return (
    <main className="grid min-h-screen place-items-center bg-[#f5f4ef] px-5">
      <div className="max-w-md rounded-2xl bg-white p-7 text-center ring-1 ring-line">
        <h1 className="display text-2xl">The studio could not load</h1>
        <p className="mt-3 text-sm text-muted">
          We could not reach the database. Your pieces are safe. Check that the Supabase project is running, then try again.
        </p>
        <button type="button" onClick={reset} className="btn btn-primary mt-6">Try again</button>
      </div>
    </main>
  );
}
