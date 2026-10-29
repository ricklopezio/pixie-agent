-- One customer-owned Supabase installation. This is the publication catalog;
-- local execution state remains in the runtime's SQLite file.
create table if not exists public.pixie_publications (
  automation_id text not null,
  revision integer not null check (revision > 0),
  artifact jsonb not null,
  published_at timestamptz not null default now(),
  primary key (automation_id, revision)
);
alter table public.pixie_publications enable row level security;
revoke all on public.pixie_publications from anon, authenticated;
grant select, insert on public.pixie_publications to service_role;
-- No browser/client access: the server-side publisher uses the secret key.
