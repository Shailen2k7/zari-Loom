-- Sales assistant app: which phones and browsers get its notifications.
-- Safe to run more than once.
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
