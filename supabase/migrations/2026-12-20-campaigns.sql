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
