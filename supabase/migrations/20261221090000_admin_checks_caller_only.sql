-- is_admin / has_admin_role are SECURITY DEFINER and signed-in users must be
-- able to execute them, because the RLS policies call them. Every policy
-- passes the caller's own id (auth.uid()), so the functions now only answer
-- for the caller: a signed-in customer can no longer call
-- /rest/v1/rpc/is_admin with someone else's id to find out who is staff.

create or replace function public.is_admin(_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select _user_id is not null
    and _user_id = auth.uid()
    and exists (
      select 1 from public.admin_profiles where user_id = _user_id and is_active
    );
$$;

create or replace function public.has_admin_role(_user_id uuid, _role public.admin_role)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select _user_id is not null
    and _user_id = auth.uid()
    and exists (
      select 1 from public.admin_profiles
      where user_id = _user_id and is_active and role = _role
    );
$$;

revoke execute on function public.is_admin(uuid) from anon, public;
revoke execute on function public.has_admin_role(uuid, public.admin_role) from anon, public;
