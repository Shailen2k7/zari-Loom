-- WhatsApp assistant: conversations, messages and settings.
-- Run once in the Supabase SQL editor. Safe to re-run.
-- Every table here has Row Level Security on and no public policy: only the server can read chats.

-- The tables below normally exist already (from schema.sql). Creating them here makes this file safe on any database.
create table if not exists conversations (
  id uuid primary key default gen_random_uuid(),
  contact_id uuid references contacts(id) on delete cascade,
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
create table if not exists ai_rules (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);
alter table ai_rules enable row level security;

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

alter table conversations enable row level security;
alter table messages enable row level security;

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
