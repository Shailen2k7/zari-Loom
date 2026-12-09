// Shown the instant a piece is tapped, while the page arrives: the layout of a product page, softly pulsing.
export default function Loading() {
  return (
    <div className="wrap py-8 md:py-12" aria-busy="true" aria-label="Loading the piece">
      <div className="h-4 w-48 animate-pulse rounded bg-line/70" />
      <div className="mt-6 grid gap-10 lg:grid-cols-[1.25fr_1fr] lg:gap-16">
        <div className="aspect-[2/3] w-full animate-pulse rounded-lg bg-line/60 sm:aspect-[4/5]" />
        <div className="space-y-4">
          <div className="h-3 w-28 animate-pulse rounded bg-line/70" />
          <div className="h-8 w-4/5 animate-pulse rounded bg-line/70" />
          <div className="h-4 w-full animate-pulse rounded bg-line/50" />
          <div className="h-4 w-11/12 animate-pulse rounded bg-line/50" />
          <div className="h-4 w-3/4 animate-pulse rounded bg-line/50" />
          <div className="!mt-8 h-8 w-32 animate-pulse rounded bg-line/70" />
          <div className="h-12 w-full animate-pulse rounded-full bg-line/70" />
          <div className="h-12 w-full animate-pulse rounded-full bg-line/50" />
        </div>
      </div>
    </div>
  );
}
