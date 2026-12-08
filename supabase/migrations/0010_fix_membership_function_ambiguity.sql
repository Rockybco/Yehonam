-- 0010: fix "column reference is ambiguous" in two membership functions.
--
-- accept_admin_invitation(...) RETURNS TABLE (user_id, username, role) and
-- revoke_admin_membership(...) RETURNS TABLE (user_id, active). Inside a
-- PL/pgSQL function those output columns are variables, so the unqualified
-- "user_id" and "active" in their bodies are ambiguous and the functions fail
-- at runtime. Migration 0008 fixed the same problem for
-- bootstrap_initial_owner only. This migration qualifies every table column
-- reference with an alias. Behaviour and signatures are unchanged.
--
-- Safe to run more than once (CREATE OR REPLACE).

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
  from public.admin_invitations i
  where i.id = p_invitation_id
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

  if v_invitation.expires_at > v_invitation.created_at + interval '15 minutes' then
    raise exception 'Invitation has expired' using errcode = '22023';
  end if;

  if exists (
    select 1 from public.admin_profiles p
    where p.user_id = p_user_id and p.active = true
  ) then
    raise exception 'This account already has administrator access' using errcode = '23505';
  end if;

  if exists (select 1 from public.admin_profiles p where p.user_id = p_user_id) then
    update public.admin_profiles ap
    set username = p_username,
        role = 'admin',
        active = true,
        revoked_at = null,
        updated_at = now()
    where ap.user_id = p_user_id;
  else
    insert into public.admin_profiles (user_id, username, role, active, created_by)
    values (p_user_id, p_username, 'admin', true, v_invitation.invited_by);
  end if;

  update public.admin_invitations ai
  set status = 'accepted',
      accepted_by = p_user_id,
      accepted_at = now(),
      updated_at = now()
  where ai.id = v_invitation.id;

  return query select p_user_id, p_username, 'admin'::text;
end;
$$;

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
  from public.admin_profiles p
  where p.user_id = p_actor_id
  for update;

  if not found or v_actor.active <> true or v_actor.role <> 'owner' then
    raise exception 'Only the platform owner can revoke access' using errcode = '42501';
  end if;

  select * into v_target
  from public.admin_profiles p
  where p.user_id = p_user_id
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

  update public.admin_profiles ap
  set active = false,
      role = 'admin',
      revoked_at = now(),
      updated_at = now()
  where ap.user_id = p_user_id;

  if p_email is not null then
    update public.admin_invitations ai
    set status = 'revoked',
        revoked_by = p_actor_id,
        revoked_at = now(),
        updated_at = now()
    where ai.email = lower(trim(p_email))
      and ai.status = 'pending';
  end if;

  return query select p_user_id, false;
end;
$$;

revoke all on function public.accept_admin_invitation(uuid, text, uuid, text, text) from public, anon, authenticated;
grant execute on function public.accept_admin_invitation(uuid, text, uuid, text, text) to service_role;

revoke all on function public.revoke_admin_membership(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.revoke_admin_membership(uuid, uuid, text) to service_role;
