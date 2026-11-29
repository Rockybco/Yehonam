-- Row Level Security and Storage policies (REVIEW ONLY — do not run yet).
--
-- Browser clients use only the Supabase anon key. Server routes use the
-- service role key, which bypasses RLS. These policies still deny anonymous
-- access and restrict direct authenticated reads to active administrators.
-- All writes are performed server-side; authenticated users have no write
-- policies on application tables.

create or replace function public.is_admin()
returns boolean
language sql
security definer
stable
set search_path = public, auth
as $$
  select exists (
    select 1
    from public.admin_profiles p
    where p.user_id = auth.uid()
      and p.active = true
      and p.role in ('owner', 'admin')
  );
$$;

revoke all on function public.is_admin() from public;
grant execute on function public.is_admin() to anon, authenticated, service_role;

alter table public.admin_profiles enable row level security;
alter table public.categories enable row level security;
alter table public.product_metadata enable row level security;
alter table public.inventory_movements enable row level security;
alter table public.orders enable row level security;
alter table public.order_lines enable row level security;
alter table public.store_settings enable row level security;

drop policy if exists "Admins read admin profiles" on public.admin_profiles;
create policy "Admins read admin profiles"
on public.admin_profiles for select to authenticated
using (user_id = auth.uid() or public.is_admin());

drop policy if exists "Admins read categories" on public.categories;
create policy "Admins read categories"
on public.categories for select to authenticated
using (public.is_admin());

drop policy if exists "Admins read product metadata" on public.product_metadata;
create policy "Admins read product metadata"
on public.product_metadata for select to authenticated
using (public.is_admin());

drop policy if exists "Admins read inventory movements" on public.inventory_movements;
create policy "Admins read inventory movements"
on public.inventory_movements for select to authenticated
using (public.is_admin());

drop policy if exists "Admins read orders" on public.orders;
create policy "Admins read orders"
on public.orders for select to authenticated
using (public.is_admin());

drop policy if exists "Admins read order lines" on public.order_lines;
create policy "Admins read order lines"
on public.order_lines for select to authenticated
using (public.is_admin());

drop policy if exists "Admins read store settings" on public.store_settings;
create policy "Admins read store settings"
on public.store_settings for select to authenticated
using (public.is_admin());

-- Public product images are not sensitive. Signed write URLs are issued only
-- by the server to verified administrators.
insert into storage.buckets (
  id,
  name,
  public,
  file_size_limit,
  allowed_mime_types
)
values (
  'product-images',
  'product-images',
  true,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp', 'image/gif']::text[]
)
on conflict (id) do update
set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Public reads product images" on storage.objects;
create policy "Public reads product images"
on storage.objects for select to anon, authenticated
using (bucket_id = 'product-images');

drop policy if exists "Admins manage product images" on storage.objects;
create policy "Admins manage product images"
on storage.objects for all to authenticated
using (
  bucket_id = 'product-images'
  and public.is_admin()
  and (storage.foldername(name))[1] ~ '^prod_[A-Za-z0-9]+$'
)
with check (
  bucket_id = 'product-images'
  and public.is_admin()
  and (storage.foldername(name))[1] ~ '^prod_[A-Za-z0-9]+$'
);
