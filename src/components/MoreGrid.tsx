"use client";
import { useState } from "react";
import type { Product } from "@/lib/types";
import { ProductCard } from "./ProductCard";

/** Pieces drawn at first, and added by each "Show more". Drawing hundreds at once is too heavy for a phone. */
const PAGE = 48;

export function MoreGrid({ products, shape }: { products: Product[]; shape: string }) {
  const [show, setShow] = useState(PAGE);
  const left = products.length - show;
  return (
    <>
      <div className={`product-grid mt-10 ${shape}`}>{products.slice(0, show).map((p, i) => <ProductCard key={p.code} p={p} priority={i < 2} />)}</div>
      {left > 0 && (
        <div className="mt-12 text-center">
          <p className="text-sm text-muted">Showing {show} of {products.length} pieces</p>
          <button type="button" className="btn btn-ghost mt-4" onClick={() => setShow(show + PAGE)}>Show {Math.min(PAGE, left)} more</button>
        </div>
      )}
    </>
  );
}
