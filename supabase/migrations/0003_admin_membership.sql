-- Database-backed administrator ownership, membership and invitations
-- (REVIEW ONLY — do not run against any Supabase project until approved).
--
-- This migration supersedes the exact-two-email allowlist model from the
-- application layer. There is no public signup path: Auth accounts are created
-- only by an explicit operator bootstrap or by a Supabase Auth invite issued
-- server-side by an active owner. All privileged writes go through
-- service-role-only functions below.

-- Roles are additive so historical schemas can be migrated in place. Existing
-- rows become regular administrators; the initial owner is bootstrapped
-- separately with scripts/bootstrap-owner.js using a configured real email.
alter table public.admin_profiles
  add column if not exists role text not null default 'admin'
    check (role in ('owner', 'admin')),
  add column if not exists created_by uuid references auth.users(id) on delete set null,
  add column if not exists revoked_at timestamptz;

-- A partial unique index enforces the single-active-owner invariant even if a
-- client or operator bypasses the application. Transfer/revoke functions also
-- lock rows and validate roles for an atomic change.
create unique index if not exists admin_profiles_single_active_owner
  on public.admin_profiles (role)
  where role = 'owner' and active = true;

create table if not exists public.admin_invitations (
  id uuid primary key default gen_random_uuid(),
  email text not null check (
    char_length(email) between 3 and 320
    and email = lower(email)
    and email ~ '^\S+@\S+\.\S+$'
  ),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  status text not null default 'pending'
    check (status in ('pending', 'accepted', 'revoked', 'expired', 'failed')),
  expires_at timestamptz not null,
  invited_by uuid not null references auth.users(id) on delete restrict,
  accepted_by uuid references auth.users(id) on delete set null,
  accepted_at timestamptz,
  revoked_by uuid references auth.users(id) on delete set null,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Only one unresolved invitation per address. Expired invitations are moved to
-- status = 'expired' by the owner API before a replacement is issued.
create unique index if not exists admin_invitations_one_pending_email
  on public.admin_invitations (email)
  where status = 'pending';

create table if not exists public.admin_ownership_transfers (
  id uuid primary key default gen_random_uuid(),
  from_user_id uuid not null references auth.users(id) on delete restrict,
  to_user_id uuid not null references auth.users(id) on delete restrict,
  from_email text not null,
  to_email text not null,
  keep_previous_owner boolean not null default false,
  note text not null default '' check (char_length(note) <= 280),
  initiated_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now()
);

drop trigger if exists admin_invitations_touch_updated_at on public.admin_invitations;
create trigger admin_invitations_touch_updated_at
before update on public.admin_invitations
for each row execute function public.touch_updated_at();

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

create or replace function public.is_owner()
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
      and p.role = 'owner'
  );
$$;

revoke all on function public.is_admin() from public;
grant execute on function public.is_admin() to anon, authenticated, service_role;
revoke all on function public.is_owner() from public;
grant execute on function public.is_owner() to anon, authenticated, service_role;

-- Tighten the earlier broad admin_profiles read policy. Invited administrators
-- may read their own row, but only the active owner may read the membership
-- list. This keeps direct PostgREST access aligned with the owner-only UI;
-- server routes continue to use the service role.
drop policy if exists "Admins read admin profiles" on public.admin_profiles;
create policy "Admins read admin profiles"
on public.admin_profiles for select to authenticated
using (user_id = auth.uid() or public.is_owner());

-- One-time operator bootstrap. It cannot be called by a browser, cannot create
-- an Auth user and refuses to run once any administrator profile exists.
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
    select 1 from public.admin_profiles
    where active = true and role = 'owner'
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

-- Accepts only a pending, unexpired invitation whose token hash and normalized
-- email address match the authenticated user supplied by the server. Existing
-- inactive rows are reactivated so a revoked administrator can be re-invited.
create or replace function public.accept_admin_invitation(
  p_invitation_id uuid,
  p_token_hash text,
  p_user_id uuid,
  p_email text,
  p_username text
)
returns table (user_id uuid, username text, role text)
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_invitation public.admin_invitations%rowtype;
  v_normalized_email text := lower(trim(p_email));
begin
  select * into v_invitation
  from public.admin_invitations
  where id = p_invitation_id
  for update;

  if not found then
    raise exception 'Invitation not found' using errcode = 'P0002';
  end if;

  if v_invitation.token_hash is distinct from p_token_hash
     or v_invitation.email is distinct from v_normalized_email then
    raise exception 'Invitation does not belong to this account' using errcode = '42501';
  end if;

  if v_invitation.status <> 'pending' then
    raise exception 'Invitation is no longer available' using errcode = '23505';
  end if;

  if v_invitation.expires_at <= now() then
    raise exception 'Invitation has expired' using errcode = '22023';
  end if;

  if exists (
    select 1 from public.admin_profiles
    where user_id = p_user_id and active = true
  ) then
    raise exception 'This account already has administrator access' using errcode = '23505';
  end if;

  if exists (select 1 from public.admin_profiles where user_id = p_user_id) then
    update public.admin_profiles
    set username = p_username,
        role = 'admin',
        active = true,
        revoked_at = null,
        updated_at = now()
    where user_id = p_user_id;
  else
    insert into public.admin_profiles (user_id, username, role, active, created_by)
    values (p_user_id, p_username, 'admin', true, v_invitation.invited_by);
  end if;

  update public.admin_invitations
  set status = 'accepted',
      accepted_by = p_user_id,
      accepted_at = now(),
      updated_at = now()
  where id = v_invitation.id;

  return query select p_user_id, p_username, 'admin'::text;
end;
$$;

-- Revocation is owner-only and never removes the sole active owner. Pending
-- invitations for the same address are revoked in the same transaction.
create or replace function public.revoke_admin_membership(
  p_actor_id uuid,
  p_user_id uuid,
  p_email text default null
)
returns table (user_id uuid, active boolean)
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_actor public.admin_profiles%rowtype;
  v_target public.admin_profiles%rowtype;
begin
  select * into v_actor
  from public.admin_profiles
  where user_id = p_actor_id
  for update;

  if not found or v_actor.active <> true or v_actor.role <> 'owner' then
    raise exception 'Only the platform owner can revoke access' using errcode = '42501';
  end if;

  select * into v_target
  from public.admin_profiles
  where user_id = p_user_id
  for update;

  if not found then
    raise exception 'Administrator not found' using errcode = 'P0002';
  end if;

  if v_target.active <> true then
    raise exception 'Administrator access is already revoked' using errcode = '22023';
  end if;

  if v_target.role = 'owner' then
    raise exception 'Transfer ownership before removing the owner account' using errcode = '42501';
  end if;

  update public.admin_profiles
  set active = false,
      role = 'admin',
      revoked_at = now(),
      updated_at = now()
  where user_id = p_user_id;

  if p_email is not null then
    update public.admin_invitations
    set status = 'revoked',
        revoked_by = p_actor_id,
        revoked_at = now(),
        updated_at = now()
    where email = lower(trim(p_email))
      and status = 'pending';
  end if;

  return query select p_user_id, false;
end;
$$;

-- Atomic ownership transfer. The partial unique index is the final guard that
-- there is never more than one active owner. The former owner is demoted or
-- deactivated in the same transaction as the recipient's promotion.
create or replace function public.transfer_admin_ownership(
  p_actor_id uuid,
  p_from_user_id uuid,
  p_to_user_id uuid,
  p_from_email text,
  p_to_email text,
  p_keep_previous_owner boolean,
  p_note text default ''
)
returns table (from_user_id uuid, to_user_id uuid, previous_owner_active boolean)
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_actor public.admin_profiles%rowtype;
  v_from public.admin_profiles%rowtype;
  v_to public.admin_profiles%rowtype;
begin
  if p_actor_id is distinct from p_from_user_id or p_from_user_id = p_to_user_id then
    raise exception 'Invalid ownership transfer request' using errcode = '42501';
  end if;

  select * into v_actor
  from public.admin_profiles
  where user_id = p_actor_id
  for update;

  if not found or v_actor.active <> true or v_actor.role <> 'owner' then
    raise exception 'Only the current owner can transfer ownership' using errcode = '42501';
  end if;

  select * into v_from
  from public.admin_profiles
  where user_id = p_from_user_id
  for update;

  if not found or v_from.active <> true or v_from.role <> 'owner' then
    raise exception 'Current owner profile is invalid' using errcode = '42501';
  end if;

  select * into v_to
  from public.admin_profiles
  where user_id = p_to_user_id
  for update;

  if not found or v_to.active <> true or v_to.role <> 'admin' then
    raise exception 'The recipient must be an active administrator' using errcode = '42501';
  end if;

  if p_keep_previous_owner then
    update public.admin_profiles
    set role = 'admin', active = true, updated_at = now()
    where user_id = p_from_user_id;
  else
    update public.admin_profiles
    set role = 'admin', active = false, revoked_at = now(), updated_at = now()
    where user_id = p_from_user_id;
  end if;

  update public.admin_profiles
  set role = 'owner', active = true, revoked_at = null, updated_at = now()
  where user_id = p_to_user_id;

  insert into public.admin_ownership_transfers (
    from_user_id,
    to_user_id,
    from_email,
    to_email,
    keep_previous_owner,
    note,
    initiated_by
  )
  values (
    p_from_user_id,
    p_to_user_id,
    lower(trim(p_from_email)),
    lower(trim(p_to_email)),
    p_keep_previous_owner,
    coalesce(p_note, ''),
    p_actor_id
  );

  return query select p_from_user_id, p_to_user_id, p_keep_previous_owner;
end;
$$;

-- No browser role may call these privileged functions or read invitation
-- metadata directly. Only serverless functions holding the service role key
-- may invoke them, after re-verifying the caller's role.
revoke all on function public.bootstrap_initial_owner(uuid, text) from public, anon, authenticated;
grant execute on function public.bootstrap_initial_owner(uuid, text) to service_role;

revoke all on function public.accept_admin_invitation(uuid, text, uuid, text, text) from public, anon, authenticated;
grant execute on function public.accept_admin_invitation(uuid, text, uuid, text, text) to service_role;

revoke all on function public.revoke_admin_membership(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.revoke_admin_membership(uuid, uuid, text) to service_role;

revoke all on function public.transfer_admin_ownership(uuid, uuid, uuid, text, text, boolean, text) from public, anon, authenticated;
grant execute on function public.transfer_admin_ownership(uuid, uuid, uuid, text, text, boolean, text) to service_role;

-- RLS is enabled on every new table. With no policies for anon/authenticated
-- and no grants to those roles, direct client access is denied in addition to
-- RLS. Service-role API routes are the only supported write path.
alter table public.admin_profiles enable row level security;
alter table public.admin_invitations enable row level security;
alter table public.admin_ownership_transfers enable row level security;

revoke all on public.admin_profiles from public, anon, authenticated;
grant select on public.admin_profiles to authenticated;
grant all on public.admin_profiles to service_role;

revoke all on public.admin_invitations from public, anon, authenticated;
grant all on public.admin_invitations to service_role;

revoke all on public.admin_ownership_transfers from public, anon, authenticated;
grant all on public.admin_ownership_transfers to service_role;

comment on table public.admin_invitations is
  'Owner-issued, hashed administrator invitations. No token is stored in plaintext.';
comment on table public.admin_ownership_transfers is
  'Audit history of atomic single-owner transfers.';
