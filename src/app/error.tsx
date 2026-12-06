"use client";
// A calm fallback for shoppers if a page cannot load for a moment.
export default function ShopError({ reset }: { error: Error; reset: () => void }) {
  return (
    <main className="grid min-h-[60vh] place-items-center px-5 py-20">
      <div className="max-w-md text-center">
        <h1 className="display text-3xl">This page did not load</h1>
        <p className="mt-3 text-muted">Please try again in a moment. You can also message us on WhatsApp and we will help.</p>
        <button type="button" onClick={reset} className="btn btn-primary mt-6">Try again</button>
      </div>
    </main>
  );
}
