-- Accepted execution evidence exported by the publisher. The Render worker owns live job state.
create table if not exists public.pixie_run_results (
  run_id text primary key,
  automation_id text not null,
  state text not null,
  result jsonb not null,
  verification jsonb,
  recorded_at timestamptz not null default now()
);
alter table public.pixie_run_results enable row level security;
revoke all on public.pixie_run_results from anon, authenticated;
grant select, insert on public.pixie_run_results to service_role;
