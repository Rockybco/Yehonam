create or replace function public.bootstrap_initial_owner(
  p_user_id uuid,
  p_username text
)
returns table (user_id uuid, username text, role text)
language plpgsql
security definer
set search_path = public, auth
as $$
begin
  if p_user_id is null or p_username is null
     or p_username !~ '^[A-Za-z0-9_-]{3,40}$' then
    raise exception 'A valid username is required' using errcode = '22023';
  end if;

  if exists (
    select 1
    from public.admin_profiles p
    where p.active = true
      and p.role = 'owner'
  ) then
    raise exception 'An active owner already exists' using errcode = '23505';
  end if;

  if exists (select 1 from public.admin_profiles) then
    raise exception 'Initial owner bootstrap is only allowed before any admin profiles exist' using errcode = '22023';
  end if;

  insert into public.admin_profiles (user_id, username, role, active, created_by)
  values (p_user_id, p_username, 'owner', true, p_user_id);

  return query select p_user_id, p_username, 'owner'::text;
end;
$$;
