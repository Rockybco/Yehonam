-- 0009: add categories.slug (the storefront key copied into Stripe product metadata).
--
-- Why: lib/admin/handlers/categories.js and products.js read and write
-- categories.slug, but migrations 0001-0008 never created the column. Without
-- it, listing categories, creating categories and creating or editing products
-- all fail.
--
-- Safe to run more than once. Existing rows get a slug derived from their name
-- (lowercase letters, numbers and hyphens, de-duplicated). REVIEW the result
-- after applying: slugs must equal the keys already stored in Stripe product
-- metadata ("category") and used by the storefront filters in shop.html:
-- haircare, bodycare, skincare, babycare, homecare.
--
-- Recovery: this migration only adds a column, a constraint and an index.
--   drop index if exists public.categories_slug_key;
--   alter table public.categories drop constraint if exists categories_slug_format;
--   alter table public.categories drop column if exists slug;

alter table public.categories
  add column if not exists slug text;

do $$
declare
  r record;
  v_base text;
  v_candidate text;
  v_n integer;
begin
  for r in
    select c.id, c.name
    from public.categories c
    where c.slug is null or btrim(c.slug) = ''
    order by c.created_at, c.id
  loop
    v_base := btrim(regexp_replace(lower(r.name), '[^a-z0-9]+', '-', 'g'), '-');
    if v_base is null or v_base = '' then
      v_base := 'category';
    end if;
    v_base := btrim(left(v_base, 40), '-');
    if v_base = '' then
      v_base := 'category';
    end if;

    v_candidate := v_base;
    v_n := 1;
    while exists (
      select 1 from public.categories x
      where x.slug = v_candidate and x.id <> r.id
    ) loop
      v_n := v_n + 1;
      v_candidate := btrim(left(v_base, 40 - length(v_n::text) - 1), '-') || '-' || v_n::text;
    end loop;

    update public.categories set slug = v_candidate where id = r.id;
  end loop;
end $$;

alter table public.categories
  alter column slug set not null;

alter table public.categories
  drop constraint if exists categories_slug_format;
alter table public.categories
  add constraint categories_slug_format
  check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) between 1 and 40);

create unique index if not exists categories_slug_key
  on public.categories (slug);

comment on column public.categories.slug is
  'Immutable storefront key, copied into Stripe product metadata as "category".';
