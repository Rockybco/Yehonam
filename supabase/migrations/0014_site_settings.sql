-- 0014: site-wide settings, starting with the homepage hero media.
-- Safe to run more than once.

create table if not exists public.site_settings (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);

alter table public.site_settings enable row level security;

-- Public can read settings (the homepage needs them). Writes stay service-role only.
drop policy if exists "Public reads site settings" on public.site_settings;
create policy "Public reads site settings"
  on public.site_settings for select
  to anon, authenticated
  using (true);

revoke all on public.site_settings from public, anon, authenticated;
grant select on public.site_settings to anon, authenticated;
grant select, insert, update, delete on public.site_settings to service_role;

insert into public.site_settings (key, value)
values ('homepage_hero', '{"type":"default"}'::jsonb)
on conflict (key) do nothing;

-- Recovery: drop table if exists public.site_settings;