-- Banaras store: full data model.
-- Run this once in the Supabase SQL editor (or `supabase db push`). Safe to re-run.
-- Row Level Security is ON for every table. The website server uses the service role key
-- (which bypasses RLS); the public "anon" key can only read live catalogue rows.

create extension if not exists "pgcrypto";

create table if not exists weavers (
  id text primary key,
  name text not null,
  village text not null default '',
  story text not null default '',
  placeholder boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists drops (
  id int primary key,               -- drop number, e.g. 7
  title text not null default '',
  opens_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists products (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  category text not null check (category in ('saree','suit_set','anarkali','suit_fabric','dupatta')),
  weave text not null default '',
  colour text not null default '',
  colour_hex text not null default '',
  colour_family text not null default '',
  occasion text[] not null default '{}',
  price int not null check (price >= 0),
  stock int not null default 0 check (stock >= 0),
  -- Copy may say "pure silk", "handloom" or "Silk Mark" ONLY when this is true.
  silk_mark boolean not null default false,
  weaver_id text references weavers(id),
  description text not null default '',
  status text not null default 'draft' check (status in ('draft','live','sold_out')),
  drop_id int references drops(id),
  featured boolean not null default false,
  on_model boolean not null default false,
  cover jsonb,                       -- optional card image {url,width,height,widths}
  details jsonb not null default '{}'::jsonb,  -- selling details: zari, motif, border, pallu, bestFor, styling, suits
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists product_media (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references products(id) on delete cascade,
  url text not null,                -- base path (with variants) or a full URL
  type text not null default 'photo' check (type in ('photo','video')),
  width int not null,
  height int not null,
  variants int[] not null default '{}',  -- pre-built webp widths, e.g. {480,800,1200}
  sort int not null default 0
);
create index if not exists product_media_product_idx on product_media(product_id);

create table if not exists contacts (
  id uuid primary key default gen_random_uuid(),
  phone text not null unique,
  name text not null default '',
  -- Consent (India DPDP Act): when, where from, and the exact words shown.
  opt_in_at timestamptz,
  opt_in_source text not null default '',   -- qr | trunk_show | website | referral | trial_form | checkout
  consent_text text not null default '',
  society text not null default '',
  segments text[] not null default '{}',
  unsubscribed_at timestamptz,
  last_read_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists conversations (
  id uuid primary key default gen_random_uuid(),
  contact_id uuid not null references contacts(id) on delete cascade,
  status text not null default 'ai' check (status in ('ai','human','closed')),
  last_message_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references conversations(id) on delete cascade,
  direction text not null check (direction in ('in','out')),
  kind text not null default 'text',
  body text not null default '',
  wa_message_id text unique,
  status text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists orders (
  id text primary key,              -- e.g. ZL-482913
  created_at timestamptz not null default now(),
  status text not null check (status in ('pending_payment','new','packed','shipped','delivered','cancelled')),
  customer_name text not null,
  phone text not null,
  email text not null default '',
  address jsonb not null,
  slot text not null default '',
  subtotal int not null,
  discount int not null default 0,
  offer_code text not null default '',
  shipping int not null default 0,
  total int not null,
  payment_method text not null check (payment_method in ('upi','card','cod')),
  payment_status text not null check (payment_status in ('pending','paid','cod_due','failed')),
  payment_ref text not null default '',
  gateway_order_id text not null default '',
  stock_taken boolean not null default false
);
create index if not exists orders_phone_idx on orders(phone);
create index if not exists orders_gateway_idx on orders(gateway_order_id);

create table if not exists order_items (
  id uuid primary key default gen_random_uuid(),
  order_id text not null references orders(id) on delete cascade,
  product_code text not null,
  name text not null,
  qty int not null check (qty > 0),
  unit_price int not null,
  line_total int not null,
  image text not null default ''
);
create index if not exists order_items_order_idx on order_items(order_id);

create table if not exists payments (
  id uuid primary key default gen_random_uuid(),
  order_id text not null references orders(id) on delete cascade,
  gateway text not null,
  gateway_payment_id text not null default '',
  amount int not null,
  status text not null,
  raw jsonb,
  created_at timestamptz not null default now()
);

create table if not exists shipments (
  id uuid primary key default gen_random_uuid(),
  order_id text not null references orders(id) on delete cascade,
  courier text not null default '',
  awb text not null default '',
  status text not null default '',
  tracking_url text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists trials (
  id text primary key,
  created_at timestamptz not null default now(),
  name text not null,
  phone text not null,
  society text not null default '',
  tower text not null default '',
  pincode text not null default '',
  slot text not null default '',
  pieces text not null default '',
  status text not null default 'booked' check (status in ('booked','done','cancelled'))
);

create table if not exists broadcasts (
  id uuid primary key default gen_random_uuid(),
  template text not null,
  segment text not null default '',
  scheduled_at timestamptz,
  status text not null default 'draft',
  estimated_cost numeric(10,2),
  created_at timestamptz not null default now()
);

create table if not exists broadcast_recipients (
  id uuid primary key default gen_random_uuid(),
  broadcast_id uuid not null references broadcasts(id) on delete cascade,
  contact_id uuid not null references contacts(id) on delete cascade,
  status text not null default 'queued',
  delivered_at timestamptz,
  read_at timestamptz,
  clicked_at timestamptz
);

create table if not exists escalations (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid references conversations(id) on delete set null,
  reason text not null,
  note text not null default '',
  resolved_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists ai_rules (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

-- Private bargaining rules per piece. No public policy: only the server can read a floor price.
create table if not exists product_sales (
  product_code text primary key references products(code) on delete cascade on update cascade,
  floor_price int check (floor_price is null or floor_price > 0),
  max_discount_pct int check (max_discount_pct is null or (max_discount_pct between 0 and 50)),
  sales_notes text not null default '',
  updated_at timestamptz not null default now()
);

create table if not exists audit_log (
  id uuid primary key default gen_random_uuid(),
  actor text not null,
  action text not null,
  detail text not null default '',
  created_at timestamptz not null default now()
);

-- WhatsApp assistant: extra columns for the inbox (see migrations/2026-12-08-whatsapp-chat.sql).
-- One conversation per WhatsApp number.
alter table conversations alter column contact_id drop not null;
alter table conversations add column if not exists phone text;
alter table conversations add column if not exists name text not null default '';
alter table conversations add column if not exists needs_owner text not null default '';
alter table conversations add column if not exists unread int not null default 0;
alter table conversations add column if not exists language text not null default '';
alter table conversations add column if not exists last_preview text not null default '';
alter table conversations add column if not exists last_inbound_at timestamptz;
alter table conversations add column if not exists state jsonb not null default '{}'::jsonb;
-- Short lock so two quick messages never get two overlapping replies.
alter table conversations add column if not exists reply_lock_until timestamptz;
create unique index if not exists conversations_phone_key on conversations(phone);
create index if not exists conversations_last_idx on conversations(last_message_at desc);

alter table messages add column if not exists sender text not null default 'customer';
alter table messages add column if not exists meta jsonb not null default '{}'::jsonb;
create index if not exists messages_conversation_idx on messages(conversation_id, created_at);


-- Take (or give back, with a negative qty) stock in one atomic step.
create or replace function take_stock(p_code text, p_qty int) returns boolean
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update products
     set stock = stock - p_qty,
         status = case when stock - p_qty <= 0 then 'sold_out'
                       when status = 'sold_out' and stock - p_qty > 0 then 'live'
                       else status end,
         updated_at = now()
   where code = p_code and stock - p_qty >= 0;
  get diagnostics n = row_count;
  return n > 0;
end $$;
revoke all on function take_stock(text, int) from public, anon, authenticated;

-- Row Level Security on every table.
do $$
declare t text;
begin
  foreach t in array array['weavers','drops','products','product_media','contacts','conversations','messages',
    'orders','order_items','payments','shipments','trials','broadcasts','broadcast_recipients','escalations',
    'ai_rules','audit_log','product_sales']
  loop
    execute format('alter table %I enable row level security', t);
  end loop;
end $$;

-- The public may read only what the storefront shows. Everything else has no policy,
-- so it is reachable only by the server (service role).
drop policy if exists "public reads live products" on products;
create policy "public reads live products" on products for select to anon, authenticated
  using (status = 'live' and stock > 0);

drop policy if exists "public reads media of live products" on product_media;
create policy "public reads media of live products" on product_media for select to anon, authenticated
  using (exists (select 1 from products p where p.id = product_id and p.status = 'live' and p.stock > 0));

drop policy if exists "public reads weavers" on weavers;
create policy "public reads weavers" on weavers for select to anon, authenticated using (true);

drop policy if exists "public reads drops" on drops;
create policy "public reads drops" on drops for select to anon, authenticated using (true);

-- Public bucket for product photos uploaded from the dashboard (webp variants, never cropped).
-- Writes happen only on the server with the service role key; the public can only read.
insert into storage.buckets (id, name, public) values ('products', 'products', true)
on conflict (id) do nothing;

-- Take the reply lock for a conversation. Returns true when this caller got it.
create or replace function take_reply_lock(p_id uuid, p_seconds int) returns boolean
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update conversations set reply_lock_until = now() + make_interval(secs => p_seconds)
   where id = p_id and (reply_lock_until is null or reply_lock_until < now());
  get diagnostics n = row_count;
  return n > 0;
end $$;
revoke all on function take_reply_lock(uuid, int) from public, anon, authenticated;

-- Assistant starts in test mode: it stores every message but replies only to your test numbers.
insert into ai_rules (key, value) values ('bot_mode', '"test"'::jsonb) on conflict (key) do nothing;
insert into ai_rules (key, value) values ('bot_test_numbers', '[]'::jsonb) on conflict (key) do nothing;
create table if not exists push_subscriptions (
  endpoint text primary key,
  p256dh text not null,
  auth text not null,
  level text not null default 'important' check (level in ('all', 'important')),
  device text not null default '',
  created_at timestamptz not null default now()
);
-- Private: only the server (service role) can read or write it.
alter table push_subscriptions enable row level security;

-- WhatsApp campaigns: contact import, message templates, sending queue and results.
-- Run once in Supabase (SQL Editor). Safe to run again. It adds only; nothing is deleted.

alter table broadcasts add column if not exists name text not null default '';
alter table broadcasts add column if not exists daily_limit int not null default 200;
alter table broadcasts add column if not exists note text not null default '';
alter table broadcasts add column if not exists created_by text not null default '';
alter table broadcasts add column if not exists finished_at timestamptz;

alter table broadcast_recipients add column if not exists phone text not null default '';
alter table broadcast_recipients add column if not exists wa_message_id text;
alter table broadcast_recipients add column if not exists error text not null default '';
alter table broadcast_recipients add column if not exists sent_at timestamptz;
alter table broadcast_recipients add column if not exists replied_at timestamptz;
alter table broadcast_recipients add column if not exists opted_out_at timestamptz;
create unique index if not exists broadcast_recipients_once on broadcast_recipients(broadcast_id, contact_id);
create unique index if not exists broadcast_recipients_wa on broadcast_recipients(wa_message_id);
create index if not exists broadcast_recipients_queue on broadcast_recipients(broadcast_id, status);
create index if not exists broadcast_recipients_phone on broadcast_recipients(phone, sent_at desc);
create index if not exists broadcast_recipients_contact on broadcast_recipients(contact_id, sent_at desc);

create table if not exists wa_templates (
  name text primary key,
  title text not null default '',
  kind text not null check (kind in ('text','photo','catalogue')),
  body text not null,
  pieces jsonb not null default '[]'::jsonb,   -- [{code, name, price}] as they were when Meta approved them
  status text not null default 'PENDING',
  reason text not null default '',
  created_at timestamptz not null default now()
);
alter table wa_templates enable row level security;
alter table broadcasts enable row level security;
alter table broadcast_recipients enable row level security;

-- Import a list. Never overwrites an existing opt-in and never brings back someone who wrote STOP.
create or replace function import_contacts(p_rows jsonb, p_group text, p_consent text, p_source text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare n_new int; n_all int; n_stop int;
begin
  create temp table _in on commit drop as
    select distinct on (r->>'phone') r->>'phone' as phone, coalesce(r->>'name','') as name
      from jsonb_array_elements(p_rows) r where r->>'phone' ~ '^91[6-9][0-9]{9}$';
  select count(*) into n_all from _in;
  select count(*) into n_stop from _in i join contacts c on c.phone = i.phone where c.unsubscribed_at is not null;
  select count(*) into n_new from _in i where not exists (select 1 from contacts c where c.phone = i.phone);
  insert into contacts as c (phone, name, segments, opt_in_at, opt_in_source, consent_text)
    select phone, name, array[p_group],
           case when p_consent <> '' then now() end,
           case when p_consent <> '' then p_source else '' end, p_consent
      from _in
  on conflict (phone) do update set
    name = case when c.name = '' then excluded.name else c.name end,
    segments = case when p_group = any(c.segments) then c.segments else c.segments || p_group end,
    opt_in_at = case when c.opt_in_at is null and c.unsubscribed_at is null then excluded.opt_in_at else c.opt_in_at end,
    opt_in_source = case when c.opt_in_at is null and c.unsubscribed_at is null then excluded.opt_in_source else c.opt_in_source end,
    consent_text = case when c.opt_in_at is null and c.unsubscribed_at is null then excluded.consent_text else c.consent_text end;
  drop table _in;
  return jsonb_build_object('total', n_all, 'added', n_new, 'updated', n_all - n_new, 'stopped', n_stop);
end $$;

-- How many people are in each group, and how many of them may get campaigns.
create or replace function contact_groups() returns table (grp text, total bigint, sendable bigint)
language sql security definer set search_path = public as $$
  select g, count(*), count(*) filter (where opt_in_at is not null and unsubscribed_at is null and phone ~ '^91[6-9][0-9]{9}$')
    from (select '' as g, c.* from contacts c
          union all
          select s as g, c.* from contacts c cross join lateral unnest(c.segments) s) x
   group by g order by count(*) desc;
$$;

-- Put everyone who agreed (in this group, or everyone when the group is empty) in the queue.
create or replace function queue_broadcast(p_id uuid, p_group text) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  insert into broadcast_recipients (broadcast_id, contact_id, phone)
    select p_id, id, phone from contacts
     where opt_in_at is not null and unsubscribed_at is null and phone ~ '^91[6-9][0-9]{9}$'
       and (p_group = '' or p_group = any(segments))
  on conflict (broadcast_id, contact_id) do nothing;
  get diagnostics n = row_count;
  return n;
end $$;

-- Take the next few people to message. Consent, STOP, the daily limit and "at most 2 a week" are
-- checked here, at the last moment. The lock makes sure two runs can never take the same person.
create or replace function claim_recipients(p_id uuid, p_limit int) returns table (id uuid, phone text)
language plpgsql security definer set search_path = public as $$
declare room int; cap int;
begin
  perform pg_advisory_xact_lock(hashtext('campaign-claim'));
  if not exists (select 1 from broadcasts b where b.id = p_id and b.status = 'running') then return; end if;
  -- A run that died half way: we cannot know if WhatsApp got it, so never send it twice.
  update broadcast_recipients r set status = 'failed', error = 'Sending was interrupted, so it was not tried again'
   where r.broadcast_id = p_id and r.status = 'sending' and r.sent_at < now() - interval '10 minutes';
  update broadcast_recipients r set status = 'skipped', error = 'Unsubscribed or no consent'
    from contacts c where c.id = r.contact_id and r.broadcast_id = p_id and r.status = 'queued'
     and (c.unsubscribed_at is not null or c.opt_in_at is null);
  update broadcast_recipients r set status = 'skipped', error = 'Already had 2 campaigns this week'
   where r.broadcast_id = p_id and r.status = 'queued'
     and (select count(*) from broadcast_recipients o where o.contact_id = r.contact_id
            and o.sent_at > now() - interval '7 days' and o.status not in ('failed','skipped')) >= 2;
  select daily_limit into cap from broadcasts b where b.id = p_id;
  select cap - count(*) into room from broadcast_recipients o
   where o.sent_at > now() - interval '24 hours' and o.status <> 'skipped';
  if least(room, p_limit) <= 0 then return; end if;
  return query
    update broadcast_recipients r set status = 'sending', sent_at = now()
     where r.id in (select q.id from broadcast_recipients q where q.broadcast_id = p_id and q.status = 'queued'
                     order by q.id limit least(room, p_limit))
    returning r.id, r.phone;
end $$;

create or replace function broadcast_stats() returns table (
  broadcast_id uuid, total bigint, queued bigint, sent bigint, delivered bigint, read bigint, replied bigint, failed bigint, skipped bigint, stopped bigint)
language sql security definer set search_path = public as $$
  select r.broadcast_id, count(*), count(*) filter (where r.status in ('queued','sending')),
         count(*) filter (where r.status in ('sent','delivered','read')),
         count(*) filter (where r.status in ('delivered','read')), count(*) filter (where r.status = 'read'),
         count(r.replied_at), count(*) filter (where r.status = 'failed'), count(*) filter (where r.status = 'skipped'),
         count(r.opted_out_at)
    from broadcast_recipients r group by r.broadcast_id;
$$;

-- Only the server may call these.
revoke all on function import_contacts(jsonb, text, text, text) from public, anon, authenticated;
revoke all on function contact_groups() from public, anon, authenticated;
revoke all on function queue_broadcast(uuid, text) from public, anon, authenticated;
revoke all on function claim_recipients(uuid, int) from public, anon, authenticated;
revoke all on function broadcast_stats() from public, anon, authenticated;
grant execute on function import_contacts(jsonb, text, text, text) to service_role;
grant execute on function contact_groups() to service_role;
grant execute on function queue_broadcast(uuid, text) to service_role;
grant execute on function claim_recipients(uuid, int) to service_role;
grant execute on function broadcast_stats() to service_role;

-- Let the API see the new tables and functions straight away.
notify pgrst, 'reload schema';
