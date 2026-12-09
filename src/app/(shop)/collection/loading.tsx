// Shown the instant a category, filter or search is chosen, while the pieces arrive.
export default function Loading() {
  return (
    <div className="wrap py-10 md:py-14" aria-busy="true" aria-label="Loading pieces">
      <div className="h-4 w-40 animate-pulse rounded bg-line/70" />
      <div className="mt-4 h-9 w-56 animate-pulse rounded bg-line/70" />
      <div className="mt-4 h-4 w-full max-w-xl animate-pulse rounded bg-line/50" />
      <div className="mt-8 h-14 w-full animate-pulse rounded-2xl bg-line/50" />
      <div className="product-grid mt-10">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i}>
            <div className="aspect-[2/3] w-full animate-pulse rounded-lg bg-line/60" />
            <div className="mt-3 h-3 w-24 animate-pulse rounded bg-line/70" />
            <div className="mt-2 h-5 w-4/5 animate-pulse rounded bg-line/70" />
            <div className="mt-2 h-4 w-16 animate-pulse rounded bg-line/50" />
          </div>
        ))}
      </div>
    </div>
  );
}
