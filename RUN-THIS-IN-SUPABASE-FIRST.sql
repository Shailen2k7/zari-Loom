-- Selling details and private bargaining rules for the WhatsApp assistant.
-- Run once in the Supabase SQL editor. Safe to re-run.

-- 1. Selling details on each piece (zari, motif, border, pallu, best for, styling, who it suits).
--    These are fine for shoppers to see, so they live on the products row.
alter table products add column if not exists details jsonb not null default '{}'::jsonb;

-- 2. Private bargaining rules: lowest price, max discount, the owner's sales notes.
--    Separate table with RLS on and NO public policy, so only the server (service role) can read it.
--    Shoppers and the public API can never see a floor price.
create table if not exists product_sales (
  product_code text primary key references products(code) on delete cascade on update cascade,
  floor_price int check (floor_price is null or floor_price > 0),
  max_discount_pct int check (max_discount_pct is null or (max_discount_pct between 0 and 50)),
  sales_notes text not null default '',
  updated_at timestamptz not null default now()
);
alter table product_sales enable row level security;

-- 3. Store-wide default discount (used when a piece has no limit of its own). ai_rules already has RLS on.
insert into ai_rules (key, value) values ('default_max_discount_pct', '10'::jsonb)
on conflict (key) do nothing;
