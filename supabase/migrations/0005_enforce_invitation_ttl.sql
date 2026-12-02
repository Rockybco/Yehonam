-- Enforce a strict 15-minute administrator invitation lifetime (REVIEW ONLY — do not run yet).
--
-- Application code now issues invitations with expires_at = created_at/server_now + 15 minutes.
-- This migration adds database-level defense in depth so acceptance cannot succeed for
-- invitations whose lifetime exceeds 15 minutes, even if a row was inserted outside the
-- application. Historical invitation rows are retained; the NOT VALID check constraint
-- validates new inserts/updates only and does not scan or reject existing rows.

alter table public.admin_invitations
  drop constraint if exists admin_invitations_expires_within_15_minutes;

alter table public.admin_invitations
  add constraint admin_invitations_expires_within_15_minutes
  check (expires_at <= created_at + interval '15 minutes') not valid;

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

  if v_invitation.expires_at > v_invitation.created_at + interval '15 minutes' then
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

revoke all on function public.accept_admin_invitation(uuid, text, uuid, text, text) from public, anon, authenticated;
grant execute on function public.accept_admin_invitation(uuid, text, uuid, text, text) to service_role;
